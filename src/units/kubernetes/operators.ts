/** Operators (kubernetes-spec §4.5): CRD, instalación con OLM, un Operator de ejemplo y OpenShift Pipelines. */
import { openshift, type KindDef } from './data';
import { createPod, podView } from './kubelet';
import { podReady } from './net';
import { addObj, clone, find, hashOf, list, ownedBy, record, recordEvery, suffix, timestamp, type Json, type K8sState, type Obj } from './state';
import { eventLines, headLines, pad, since, type KindView } from './viewkit';

/** ¿Existe ese tipo en este clúster? Los propios de OpenShift y los que trae un CRD, no siempre. */
export const kindAvailable = (s: K8sState, k: KindDef): boolean => (!k.only || k.only === s.kind) && (!k.crd || Boolean(find(s, 'CustomResourceDefinition', undefined, `${k.plural}.${k.group}`)));

// ------------------------------------------------------------------ OLM

const packageOf = (sub: Obj) => openshift.packages.find((p) => p.name === sub.spec.name && p.catalog === sub.spec.source);
const planName = (sub: Obj): string => `install-${suffix({ seed: hashOf(sub.metadata.uid + sub.spec.channel) }, 5)}`;

export function installCrd(s: K8sState, name: string, kind: string): void {
  if (find(s, 'CustomResourceDefinition', undefined, name)) return;
  const [plural, ...group] = name.split('.');
  addObj(s, { apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition', metadata: { name }, spec: { group: group.join('.'), names: { kind, plural }, scope: 'Namespaced' } });
}

/** Subscription → InstallPlan → ClusterServiceVersion → Deployment del Operator y sus CRD. */
export function olm(s: K8sState): void {
  for (const sub of list(s, 'Subscription')) {
    const st = (sub.status ??= { state: '' });
    const ns = sub.metadata.namespace!;
    const pkg = packageOf(sub);
    const fail = (message: string) => {
      st.conditions = [{ type: 'ResolutionFailed', status: 'True', reason: 'ConstraintsNotSatisfiable', message }];
      recordEvery(s, sub, 'Warning', 'ResolutionFailed', message, 'operator-lifecycle-manager', 30);
    };
    if (!pkg) {
      fail(`constraints not satisfiable: no operators found in package ${sub.spec.name} in the catalog referenced by subscription ${sub.metadata.name}, subscription ${sub.metadata.name} exists`);
      continue;
    }
    const channel = pkg.channels[sub.spec.channel ?? pkg.defaultChannel];
    if (!channel) {
      fail(`constraints not satisfiable: no operators found in channel ${sub.spec.channel} of package ${sub.spec.name} in the catalog referenced by subscription ${sub.metadata.name}, subscription ${sub.metadata.name} exists`);
      continue;
    }
    // Sin OperatorGroup, OLM no hace nada en ese namespace.
    if (!list(s, 'OperatorGroup', ns).length) continue;
    delete st.conditions;
    const name = planName(sub);
    let plan = find(s, 'InstallPlan', ns, name);
    if (!plan) {
      const approval = sub.spec.installPlanApproval ?? 'Automatic';
      plan = addObj(s, { apiVersion: 'operators.coreos.com/v1alpha1', kind: 'InstallPlan', metadata: { name, namespace: ns, owner: sub.metadata.uid }, spec: { approval, approved: approval !== 'Manual', clusterServiceVersionNames: [channel.csv] } });
      st.state = approval === 'Manual' ? 'UpgradePending' : 'AtLatestKnown';
      Object.assign(st, { currentCSV: channel.csv, installplan: { name } });
    }
    if (!plan.spec.approved) continue;
    plan.done ??= s.clock + 4;
    if (s.clock < plan.done || find(s, 'ClusterServiceVersion', ns, channel.csv)) continue;
    st.state = 'AtLatestKnown';
    st.installedCSV = channel.csv;
    for (const [crd, kind] of Object.entries(pkg.crds)) installCrd(s, crd, kind);
    const csv = addObj(s, { apiVersion: 'operators.coreos.com/v1alpha1', kind: 'ClusterServiceVersion', metadata: { name: channel.csv, namespace: ns }, spec: { displayName: pkg.displayName, version: channel.version, replaces: '' } });
    record(s, csv, 'Normal', 'InstallSucceeded', 'install strategy completed with no errors', 'operator-lifecycle-manager');
    for (const d of pkg.deployments) if (!find(s, 'Deployment', ns, d)) addObj(s, { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: d, namespace: ns, owner: csv.metadata.uid }, spec: { replicas: 1, selector: { matchLabels: { name: d } }, template: { metadata: { labels: { name: d } }, spec: { containers: [{ name: d, image: openshift.operatorImage }] } } } });
  }
}
export function csvPhase(s: K8sState, csv: Obj): string {
  const ds = ownedBy(s, csv.metadata.uid, 'Deployment');
  const ready = ds.every((d) => list(s, 'Pod', csv.metadata.namespace).some((p) => p.metadata.labels?.name === d.metadata.name && podReady(s, p)));
  return ready ? 'Succeeded' : 'Installing';
}
const planPhase = (s: K8sState, o: Obj): string => (!o.spec.approved ? 'RequiresApproval' : o.done !== undefined && s.clock >= o.done ? 'Complete' : 'Installing');

// ------------------------------------------------------------------ Operator de bases de datos (m12.l1)

/** Un Operator de ejemplo: por cada `Database` crea StatefulSet, Services y Secret, y los mantiene. */
export function databases(s: K8sState): boolean {
  let changed = false;
  // Sin el Operator en marcha, los objetos se guardan y nadie los atiende.
  const operator = list(s, 'Deployment').find((d) => d.metadata.name === 'database-operator');
  if (!operator || !list(s, 'Pod', operator.metadata.namespace).some((p) => p.metadata.name.startsWith('database-operator') && podReady(s, p))) return false;
  for (const db of list(s, 'Database')) {
    const { name, namespace } = db.metadata;
    const owner = db.metadata.uid;
    const make = (kind: string, apiVersion: string, n: string, body: Json) => {
      if (find(s, kind, namespace, n)) return;
      addObj(s, { apiVersion, kind, metadata: { name: n, namespace: namespace!, labels: { 'datos.example.com/database': name }, owner }, ...body });
      record(s, db, 'Normal', 'Created', `Created ${kind} ${n}`, 'database-operator');
      changed = true;
    };
    const sel = { 'datos.example.com/database': name };
    make('Secret', 'v1', `${name}-credenciales`, { type: 'Opaque', data: { password: btoa(suffix({ seed: hashOf(owner) }, 16)) } });
    make('Service', 'v1', name, { spec: { type: 'ClusterIP', clusterIP: `172.30.${(hashOf(owner) % 250) + 1}.${(hashOf(name) % 250) + 2}`, selector: { ...sel, rol: 'db' }, ports: [{ port: 5432, protocol: 'TCP', targetPort: 5432 }] } });
    make('StatefulSet', 'apps/v1', name, {
      spec: { replicas: db.spec.replicas ?? 1, serviceName: name, selector: { matchLabels: { ...sel, rol: 'db' } }, template: { metadata: { labels: { ...sel, rol: 'db' } }, spec: { containers: [{ name: 'postgres', image: openshift.databaseImage, env: [{ name: 'POSTGRES_PASSWORD', valueFrom: { secretKeyRef: { name: `${name}-credenciales`, key: 'password' } } }], volumeMounts: [{ name: 'datos', mountPath: '/var/lib/pgsql/data' }] }] } }, volumeClaimTemplates: [{ metadata: { name: 'datos' }, spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: db.spec.storage ?? '1Gi' } } } }] },
    });
    const sts = find(s, 'StatefulSet', namespace, name)!;
    const want = db.spec.replicas ?? 1;
    if (sts.spec.replicas !== want) {
      record(s, db, 'Normal', 'Scaled', `StatefulSet ${name}: ${sts.spec.replicas} -> ${want} replicas`, 'database-operator');
      sts.spec.replicas = want;
      changed = true;
    }
  }
  return changed;
}
const dbReady = (s: K8sState, o: Obj): number => list(s, 'Pod', o.metadata.namespace).filter((p) => p.metadata.labels?.['datos.example.com/database'] === o.metadata.name && podReady(s, p)).length;

// ------------------------------------------------------------------ OpenShift Pipelines (Tekton)

/** Ejecuta una línea `oc …` de un paso. La pone `commands/oc.ts`, para no depender de él. */
let runStep: (s: K8sState, line: string, ns: string) => { text: string[]; code: number } = () => ({ text: [], code: 0 });
export const setStepRunner = (fn: typeof runStep): void => void (runStep = fn);

const fillParams = (text: string, params: Record<string, string>): string => text.replace(/\$\(params\.([\w-]+)\)/g, (_, k: string) => params[k] ?? '');
const paramsOf = (defs: Json[] | undefined, given: Json[] | undefined): Record<string, string> => ({ ...Object.fromEntries((defs ?? []).filter((d) => d.default !== undefined).map((d) => [d.name, String(d.default)])), ...Object.fromEntries((given ?? []).map((g) => [g.name, String(g.value)])) });

/** Un PipelineRun lanza un TaskRun por tarea, en orden, y cada uno corre en un Pod. */
export function pipelines(s: K8sState): void {
  for (const pr of list(s, 'PipelineRun')) {
    const st = (pr.status ??= { start: s.clock });
    if (st.outcome) continue;
    const ns = pr.metadata.namespace!;
    const end = (ok: boolean, reason: string, message: string) => {
      Object.assign(st, { outcome: ok ? 'True' : 'False', reason, message, end: s.clock });
      record(s, pr, ok ? 'Normal' : 'Warning', reason, message, 'PipelineRun');
      s.emitted.push(`pipelinerun:${pr.metadata.name}:${ok ? 'succeeded' : 'failed'}`);
    };
    const pipe = find(s, 'Pipeline', ns, pr.spec.pipelineRef?.name);
    if (!pipe) {
      end(false, 'CouldntGetPipeline', `Error retrieving pipeline for pipelinerun ${ns}/${pr.metadata.name}: pipelines.tekton.dev "${pr.spec.pipelineRef?.name}" not found`);
      continue;
    }
    const params = paramsOf(pipe.spec.params, pr.spec.params);
    const missing = ((pipe.spec.params ?? []) as Json[]).find((p) => params[p.name] === undefined);
    if (missing) {
      end(false, 'ParameterMissing', `PipelineRun ${ns}/${pr.metadata.name} parameters is missing some parameters required by Pipeline ${pipe.metadata.name}'s parameters: pipelineRun missing parameters: [${missing.name}]`);
      continue;
    }
    const tasks = pipe.spec.tasks as Json[];
    const runs = ownedBy(s, pr.metadata.uid, 'TaskRun');
    const of = (t: Json) => runs.find((r) => r.metadata.labels?.['tekton.dev/pipelineTask'] === t.name);
    for (const r of runs) {
      if (r.status.outcome) continue;
      const pod = find(s, 'Pod', ns, `${r.metadata.name}-pod`);
      const phase = pod && podView(s, pod, () => true).phase;
      if (phase !== 'Succeeded' && phase !== 'Failed') continue;
      Object.assign(r.status, { outcome: phase === 'Succeeded' && !r.status.code ? 'True' : 'False', reason: phase === 'Succeeded' && !r.status.code ? 'Succeeded' : 'Failed', end: s.clock });
    }
    const bad = runs.find((r) => r.status.outcome === 'False');
    if (bad) {
      end(false, 'Failed', `Tasks Completed: ${runs.length} (Failed: 1, Cancelled 0), Skipped: ${tasks.length - runs.length}`);
      continue;
    }
    if (tasks.every((t) => of(t)?.status.outcome === 'True')) {
      end(true, 'Succeeded', `Tasks Completed: ${tasks.length} (Failed: 0, Cancelled 0), Skipped: 0`);
      continue;
    }
    for (const t of tasks) {
      if (of(t) || !((t.runAfter ?? []) as string[]).every((n) => runs.some((r) => r.metadata.labels?.['tekton.dev/pipelineTask'] === n && r.status.outcome === 'True'))) continue;
      const task = find(s, 'Task', ns, t.taskRef?.name);
      if (!task) {
        end(false, 'CouldntGetTask', `Pipeline ${ns}/${pipe.metadata.name} can't be Run; it contains Tasks that don't exist: Couldn't retrieve Task "${t.taskRef?.name}"`);
        break;
      }
      const own = paramsOf(task.spec.params, ((t.params ?? []) as Json[]).map((p) => ({ ...p, value: fillParams(String(p.value), params) })));
      const logs: string[] = [];
      let code = 0;
      for (const step of task.spec.steps as Json[])
        for (const line of fillParams(String(step.script ?? ''), own).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))) {
          if (code) break;
          if (/^(oc|kubectl) /.test(line)) {
            const r = runStep(s, line, ns);
            logs.push(...r.text);
            code = r.code;
          } else logs.push(/^echo /.test(line) ? line.slice(5).replace(/^["']|["']$/g, '') : line);
        }
      const name = `${pr.metadata.name}-${t.name}`;
      const run = addObj(s, { apiVersion: 'tekton.dev/v1', kind: 'TaskRun', metadata: { name, namespace: ns, labels: { 'tekton.dev/pipelineRun': pr.metadata.name, 'tekton.dev/pipelineTask': t.name }, owner: pr.metadata.uid }, spec: { taskRef: clone(t.taskRef) }, status: { start: s.clock, code } });
      createPod(s, { name: `${name}-pod`, namespace: ns, owner: run.metadata.uid, labels: { 'tekton.dev/pipelineRun': pr.metadata.name, 'tekton.dev/taskRun': name }, spec: { restartPolicy: 'Never', containers: [{ name: `step-${task.spec.steps[0].name ?? 'unnamed-0'}`, image: task.spec.steps[0].image, command: ['sh', '-c', `${logs.map((l) => `echo '${l.replace(/'/g, '’')}'`).join('; ')}${code ? `; exit ${code}` : ''}`] }] } });
    }
  }
}

// ------------------------------------------------------------------ tablas

const run: KindView = {
  head: ['NAME', 'SUCCEEDED', 'REASON', 'STARTTIME', 'COMPLETIONTIME'],
  row: (s, o) => [o.metadata.name, o.status?.outcome ?? 'Unknown', o.status?.reason ?? 'Running', since(s, o), o.status?.end === undefined ? '' : `${s.clock - o.status.end}s`],
  status: (_s, o) => ({ conditions: [{ type: 'Succeeded', status: o.status?.outcome ?? 'Unknown', reason: o.status?.reason ?? 'Running', ...(o.status?.message ? { message: o.status.message } : {}) }], startTime: timestamp(o.status?.start ?? o.metadata.created) }),
  describe: (s, o) => [...headLines(o, 14), 'Status:', `  Succeeded:  ${o.status?.outcome ?? 'Unknown'}`, `  Reason:     ${o.status?.reason ?? 'Running'}`, ...(o.status?.message ? [`  Message:    ${o.status.message}`] : []), ...eventLines(s, o)],
};
const named: KindView = { head: ['NAME', 'AGE'], row: (s, o) => [o.metadata.name, since(s, o)] };

export const operatorViews: Record<string, KindView> = {
  CustomResourceDefinition: { head: ['NAME', 'CREATED AT'], row: (_s, o) => [o.metadata.name, timestamp(o.metadata.created)], describe: (_s, o) => [`Name:   ${o.metadata.name}`, 'Spec:', `  Group:  ${o.spec.group}`, '  Names:', `    Kind:    ${o.spec.names.kind}`, `    Plural:  ${o.spec.names.plural}`, `  Scope:  ${o.spec.scope}`] },
  Subscription: {
    head: ['NAME', 'PACKAGE', 'SOURCE', 'CHANNEL'], row: (_s, o) => [o.metadata.name, o.spec.name, o.spec.source, o.spec.channel ?? ''],
    status: (_s, o) => o.status,
    describe: (s, o) => [...headLines(o, 14), 'Spec:', `  Channel:                ${o.spec.channel ?? ''}`, `  Install Plan Approval:  ${o.spec.installPlanApproval ?? 'Automatic'}`, `  Name:                   ${o.spec.name}`, `  Source:                 ${o.spec.source}`, `  Source Namespace:       ${o.spec.sourceNamespace}`, 'Status:', ...((o.status?.conditions ?? []) as Json[]).flatMap((c) => ['  Conditions:', `    Message:  ${c.message}`, `    Reason:   ${c.reason}`, `    Status:   ${c.status}`, `    Type:     ${c.type}`]), ...(o.status?.installplan ? [`  Install Plan:  ${o.status.installplan.name}`] : []), ...(o.status?.installedCSV ? [`  Installed CSV:  ${o.status.installedCSV}`] : []), `  State:  ${o.status?.state ?? ''}`, ...eventLines(s, o)],
  },
  InstallPlan: { head: ['NAME', 'CSV', 'APPROVAL', 'APPROVED'], row: (_s, o) => [o.metadata.name, o.spec.clusterServiceVersionNames[0], o.spec.approval, String(o.spec.approved)], status: (s, o) => ({ phase: planPhase(s, o) }), describe: (s, o) => [...headLines(o, 14), 'Spec:', `  Approval:  ${o.spec.approval}`, `  Approved:  ${o.spec.approved}`, `  Cluster Service Version Names:  ${o.spec.clusterServiceVersionNames.join(', ')}`, 'Status:', `  Phase:  ${planPhase(s, o)}`] },
  ClusterServiceVersion: { head: ['NAME', 'DISPLAY', 'VERSION', 'REPLACES', 'PHASE'], row: (s, o) => [o.metadata.name, o.spec.displayName, o.spec.version, o.spec.replaces ?? '', csvPhase(s, o)], status: (s, o) => ({ phase: csvPhase(s, o) }) },
  OperatorGroup: named, CatalogSource: { head: ['NAME', 'DISPLAY', 'TYPE', 'PUBLISHER', 'AGE'], row: (s, o) => [o.metadata.name, o.spec.displayName, 'grpc', o.spec.publisher, since(s, o)] },
  PackageManifest: {
    head: ['NAME', 'CATALOG', 'AGE'], row: (s, o) => [o.metadata.name, o.catalog, since(s, o)],
    describe: (_s, o) => [`${pad('Name', 20)}${o.metadata.name}`, `${pad('Catalog Source', 20)}${o.source}`, `${pad('Default Channel', 20)}${o.defaultChannel}`, 'Channels:', ...(o.channels as Json[]).map((c) => `  ${c.name}  ${c.csv}`), `${pad('Install Modes', 20)}${o.modes.join(', ')}`],
  },
  Database: { head: ['NAME', 'ENGINE', 'REPLICAS', 'READY', 'AGE'], row: (s, o) => [o.metadata.name, `postgres ${o.spec.version ?? '16'}`, String(o.spec.replicas ?? 1), String(dbReady(s, o)), since(s, o)], status: (s, o) => ({ phase: dbReady(s, o) >= (o.spec.replicas ?? 1) ? 'Ready' : 'Creating', readyReplicas: dbReady(s, o) }), describe: (s, o) => [...headLines(o, 14), 'Spec:', ...Object.entries(o.spec as Json).map(([k, v]) => `  ${k}:  ${v}`), 'Status:', `  Phase:           ${dbReady(s, o) >= (o.spec.replicas ?? 1) ? 'Ready' : 'Creating'}`, `  Ready Replicas:  ${dbReady(s, o)}`, ...eventLines(s, o)] },
  Pipeline: named, Task: named, PipelineRun: run, TaskRun: run,
  Certificate: named, Issuer: named, ClusterIssuer: named,
};

export function operatorVirtual(s: K8sState, kind: string): Obj[] | undefined {
  if (kind !== 'PackageManifest') return undefined;
  return openshift.packages.map((p) => ({ apiVersion: 'packages.operators.coreos.com/v1', kind, metadata: { name: p.name, namespace: 'openshift-marketplace', uid: `pkg-${p.name}`, created: -s.cluster.ageDays * 86400, generation: 1 }, catalog: p.catalogName, source: p.catalog, defaultChannel: p.defaultChannel, channels: Object.entries(p.channels).map(([name, c]) => ({ name, csv: c.csv })), modes: p.modes }));
}
