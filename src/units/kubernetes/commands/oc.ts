/** `oc` (kubernetes-spec §4.6): lo mismo que `kubectl`, más lo propio de OpenShift. */
import { normalizePath, type TermLine } from '@core/sim';
import { checkManifest, createObject, KubeError, notFound } from '../api';
import { advanceUntil, rolloutStatus } from '../controllers';
import { findImage, kindOf, openshift } from '../data';
import { routeHost } from '../entry';
import { buildPhase, buildPod, createProject, grantAdmin, imageStream, pinned, projectsOf, resolveTag, setTag, startBuild, tagsOf, TRIGGERS, triggerFor } from '../openshift';
import { setStepRunner } from '../operators';
import { can, currentUser, isAdmin } from '../security';
import { age, emit, errLines, fail, find, list, ok, out, simFail, type Json, type K8sState, type Obj, type Out } from '../state';
import { on, one, parseArgs, UsageError, VALUE, type Args } from './args';
import { kubectl } from './kubectl';

const HOST = (s: K8sState): string => s.cluster.server;
/** Contextos con el nombre que les pone `oc`: proyecto/servidor/usuario. */
function enter(s: K8sState, user: string, project: string): void {
  const name = `${project}/api-lab-example-com:6443/${user}`;
  const ctx = { name, cluster: 'api-lab-example-com:6443', user, namespace: project };
  s.contexts = [...s.contexts.filter((c) => c.name !== name), ctx];
  s.currentContext = name;
  s.namespace = project;
}

interface Ctx {
  s: K8sState;
  a: Args;
  ns: string;
  user: string;
}
type Cmd = (c: Ctx) => Out;

function login({ s, a }: Ctx): Out {
  const token = one(a, 'token');
  let user = one(a, 'username');
  if (token) {
    user = Object.keys(openshift.users).find((u) => `sha256~${u}-${openshift.users[u]}` === token);
    if (!user) return fail('error: The token provided is invalid or expired.');
  } else {
    if (!user) return simFail('indica el usuario con -u y la contraseña con -p, o usa --token.');
    if (!one(a, 'password')) return simFail(`aquí no se puede escribir la contraseña aparte: usa oc login -u ${user} -p <contraseña>.`);
    if (openshift.users[user] !== one(a, 'password')) return fail('Login failed (401 Unauthorized)\nVerify you have provided the correct credentials.');
  }
  const mine = projectsOf(s, user).filter((p) => !isAdmin(user!) || p === 'default' || !/^(openshift|kube)/.test(p));
  const project = mine[0] ?? 'default';
  enter(s, user, project);
  emit(s, `login:${user}`);
  const head = token ? [`Logged into "${HOST(s)}" as "${user}" using the token provided.`, ''] : ['Login successful.', ''];
  if (!mine.length) return ok(...head, "You don't have any projects. You can try to create a new project, by running", '', '    oc new-project <projectname>', '');
  if (mine.length === 1) return ok(...head, `You have one project on this server: "${project}"`, '', `Using project "${project}".`);
  return ok(...head, "You have access to the following projects and can switch between them with 'oc project <projectname>':", '', ...mine.map((p) => `  ${p === project ? '*' : ' '} ${p}`), '', `Using project "${project}".`);
}

function newProject({ s, a, user }: Ctx): Out {
  const name = a.pos[0];
  if (!name) return fail('error: must have exactly one argument');
  if (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(name)) return fail(`The ProjectRequest "${name}" is invalid: metadata.name: Invalid value: "${name}": a lowercase RFC 1123 label must consist of lower case alphanumeric characters or '-', and must start and end with an alphanumeric character`);
  if (find(s, 'Namespace', undefined, name)) return fail(`Error from server (AlreadyExists): project.project.openshift.io "${name}" already exists`);
  createProject(s, name, user);
  enter(s, user, name);
  return ok(`Now using project "${name}" on server "${HOST(s)}".`, '', "You can add applications to this project with the 'new-app' command. For example, try:", '', '    oc new-app rails-postgresql-example', '', 'to build a new example application in Ruby. Or use kubectl to deploy a simple Kubernetes application:', '', '    kubectl create deployment hello-node --image=registry.k8s.io/e2e-test-images/agnhost:2.43 -- /agnhost serve-hostname');
}

function project({ s, a, user }: Ctx): Out {
  const name = a.pos[0];
  if (!name) return on(a, 'quiet') ? ok(s.namespace) : ok(`Using project "${s.namespace}" on server "${HOST(s)}".`);
  const mine = projectsOf(s, user);
  if (!mine.includes(name)) return fail(`error: A project named "${name}" does not exist on "${HOST(s)}".${mine.length === 1 ? `\nYou have one project on this server: ${mine[0]}` : mine.length ? `\nYour projects are:${mine.map((p) => `\n* ${p}`).join('')}` : ''}`);
  if (name === s.namespace) return ok(`Already on project "${name}" on server "${HOST(s)}".`);
  enter(s, user, name);
  return ok(`Now using project "${name}" on server "${HOST(s)}".`);
}

function status({ s, ns }: Ctx): Out {
  const lines = [`In project ${ns} on server ${HOST(s)}`, ''];
  const svcs = list(s, 'Service', ns).filter((v) => v.metadata.name !== 'kubernetes');
  const seen = new Set<Obj>();
  const deploy = (d: Obj, pre: string) => {
    seen.add(d);
    const r = rolloutStatus(s, d);
    const raw = d.metadata.annotations?.[TRIGGERS];
    const from = raw ? `istag/${(JSON.parse(raw) as Json[])[0].from.name}` : (d.spec.template.spec.containers as Json[])[0].image;
    return [`${pre}deployment/${d.metadata.name} deploys ${from}`, `${pre}  deployment #${d.metadata.annotations?.['deployment.kubernetes.io/revision'] ?? 1} ${r.complete ? 'running' : 'deployed'} for ${age(s.clock - d.metadata.created)}${r.complete ? '' : ` - ${r.available}/${r.desired} pods`}${r.complete ? ` - ${r.desired} pod${r.desired === 1 ? '' : 's'}` : ''}`];
  };
  for (const v of svcs) {
    const routes = list(s, 'Route', ns).filter((r) => r.spec.to?.name === v.metadata.name);
    const port = (v.spec.ports ?? [])[0];
    lines.push(...(routes.length ? routes.map((r) => `${r.spec.tls ? 'https' : 'http'}://${routeHost(s, r)} ${r.spec.tls ? `(${r.spec.tls.termination}) ` : ''}to pod port ${r.spec.port?.targetPort ?? port?.targetPort} (svc/${v.metadata.name})`) : [`svc/${v.metadata.name} - ${v.spec.clusterIP}:${port?.port}${port?.targetPort && port.targetPort !== port.port ? ` -> ${port.targetPort}` : ''}`]));
    for (const d of list(s, 'Deployment', ns)) if (v.spec.selector && Object.entries(v.spec.selector as Record<string, string>).every(([k, x]) => d.spec.template.metadata?.labels?.[k] === x)) lines.push(...deploy(d, '  '));
    lines.push('');
  }
  for (const d of list(s, 'Deployment', ns)) if (!seen.has(d)) lines.push(...deploy(d, ''), '');
  if (lines.length === 2) return ok(...lines, "You have no services, deployment configs, or build configs.", "Run 'oc new-app' to create an application.");
  return ok(...lines, "View details with 'oc describe <resource>/<name>' or list resources with 'oc get all'.");
}

const short = (t: string): string => (t.split('@sha256:')[1] ?? t).slice(0, 7);

function newApp(c: Ctx): Out {
  const { s, a, ns } = c;
  const imageFlag = one(a, 'image') ?? one(a, 'docker-image');
  const arg = imageFlag ?? a.pos[0];
  if (!arg) return fail("error: You must specify one or more images, image streams, templates, or source code locations to create an application.\n\nTo list all local templates and image streams, use:\n\n  oc new-app -L");
  const source = !imageFlag && (/~/.test(arg) || /^https?:\/\//.test(arg));
  const [builder, repo] = arg.includes('~') ? (arg.split('~') as [string, string]) : [undefined, arg];
  const name = one(a, 'name') ?? (source ? repo.split('/').pop()!.replace(/\.git$/, '') : arg.split('/').pop()!.split(/[:@]/)[0]!);
  if (source && !builder) return simFail('indica la imagen constructora delante del repositorio: oc new-app <imagen>~<repositorio>.');
  // También vale el nombre de un ImageStream del proyecto.
  const local = source ? undefined : resolveTag(s, ns, arg);
  const img = findImage(source ? builder! : (local ?? arg));
  if (!img) return fail(`error: unable to locate any local docker images with name "${source ? builder : arg}"\n\nThe 'oc new-app' command will match arguments to the following types:\n\n  1. Images tagged into image streams in the current project or the 'openshift' project\n  2. Images in the container storage, on remote registry, or on the local container engine\n  3. Templates in the current project or the 'openshift' project\n  4. Git repository URLs or local paths that point to Git repositories\n\nSee 'oc new-app -h' for examples.`);
  if (find(s, 'Deployment', ns, name)) return fail(`error: deployments.apps "${name}" already exists`);
  const env = (a.flags.get('env') ?? []).map((e) => ({ name: e.slice(0, e.indexOf('=')), value: e.slice(e.indexOf('=') + 1) }));
  const port = source ? 8080 : img.port;
  const labels = { app: name, 'app.kubernetes.io/component': name, 'app.kubernetes.io/instance': name };
  const note = { 'openshift.io/generated-by': 'OpenShiftNewApp' };
  const ref = local ?? pinned(source ? builder! : arg)!;
  const follows = local ? (arg.includes(':') ? arg : `${arg}:latest`) : `${name}:latest`;
  const lines = local ? [`--> Found image ${short(ref)} in image stream "${ns}/${arg.split(':')[0]}" under tag "${follows.split(':')[1]}" for "${arg}"`, '', '--> Creating resources ...'] : [`--> Found container image ${short(ref)} (3 weeks old) from ${arg.includes('/') && arg.split('/')[0]!.includes('.') ? arg.split('/')[0] : 'Docker Hub'} for "${source ? builder : arg}"`, '', ...(source ? [`    * An image stream tag will be created as "${builder!.split('/').pop()!.split(':')[0]}:latest" that will track the source image`, `    * A source build using source code from ${repo} will be created`, `      * The resulting image will be pushed to image stream tag "${name}:latest"`] : [`    * An image stream tag will be created as "${name}:latest" that will track this image`]), '', '--> Creating resources ...'];
  const made = (k: string, n = name) => lines.push(`    ${k} "${n}" created`);
  if (!local) {
    const is = imageStream(s, ns, name);
    is.metadata.labels = labels;
    made('imagestream.image.openshift.io');
    if (!source) setTag(s, is, 'latest', ref, arg);
  }
  let bc: Obj | undefined;
  if (source) {
    bc = createObject(s, checkManifest({ apiVersion: 'build.openshift.io/v1', kind: 'BuildConfig', metadata: { name, labels, annotations: note }, spec: { source: { git: { uri: repo }, type: 'Git' }, strategy: { sourceStrategy: { from: { kind: 'DockerImage', name: builder } }, type: 'Source' }, output: { to: { kind: 'ImageStreamTag', name: `${name}:latest` } }, triggers: [{ type: 'ConfigChange' }, { type: 'ImageChange' }] } }, name), ns);
    made('buildconfig.build.openshift.io');
  }
  createObject(s, checkManifest({ apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name, labels, annotations: { ...note, [TRIGGERS]: JSON.stringify([triggerFor(follows, name)]) } }, spec: { replicas: 1, selector: { matchLabels: { deployment: name } }, template: { metadata: { labels: { deployment: name }, annotations: note }, spec: { containers: [{ name, image: source ? ' ' : ref, ...(env.length ? { env } : {}), ...(port ? { ports: [{ containerPort: port, protocol: 'TCP' }] } : {}) }] } } } }, name), ns);
  made('deployment.apps');
  if (port) {
    createObject(s, checkManifest({ apiVersion: 'v1', kind: 'Service', metadata: { name, labels, annotations: note }, spec: { selector: { deployment: name }, ports: [{ name: `${port}-tcp`, port, protocol: 'TCP', targetPort: port }] } }, name), ns);
    made('service');
  }
  lines.push('--> Success');
  if (bc) {
    startBuild(s, bc);
    lines.push(`    Build scheduled, use 'oc logs -f buildconfig/${name}' to track its progress.`);
  }
  if (port) lines.push('    Application is not exposed. You can expose services to the outside world by executing one or more of the commands below:', `     'oc expose service/${name}' `);
  return ok(...lines, "    Run 'oc status' to view your app.");
}

function makeRoute({ s, a, ns }: Ctx, svcName: string, tls: Json | undefined, name: string, verb: 'exposed' | 'created'): Out {
  const svc = find(s, 'Service', ns, svcName);
  if (!svc) throw notFound(kindOf('Service')!, svcName);
  if (find(s, 'Route', ns, name)) throw new KubeError(`Error from server (AlreadyExists): routes.route.openshift.io "${name}" already exists`);
  const first = (svc.spec.ports ?? [])[0];
  const asked = one(a, 'port');
  const port = asked ? (/^\d+$/.test(asked) ? Number(asked) : asked) : (first?.name ?? first?.targetPort);
  createObject(s, checkManifest({ apiVersion: 'route.openshift.io/v1', kind: 'Route', metadata: { name, ...(svc.metadata.labels ? { labels: svc.metadata.labels } : {}) }, spec: { host: one(a, 'hostname') ?? `${name}-${ns}.${s.cluster.entry.domain}`, ...(one(a, 'path') ? { path: one(a, 'path') } : {}), port: { targetPort: port }, ...(tls ? { tls } : {}), to: { kind: 'Service', name: svcName, weight: 100 }, wildcardPolicy: 'None' } }, name), ns);
  return ok(`route.route.openshift.io/${name} ${verb}`);
}

function importImage({ s, a, ns }: Ctx): Out {
  const arg = a.pos[0];
  if (!arg) return fail('error: you must specify the name of an image stream');
  const [name, tag = 'latest'] = arg.split(':') as [string, string?];
  const is = find(s, 'ImageStream', ns, name);
  const from = one(a, 'from') ?? (is && tagsOf(is)[tag]?.[0]?.from);
  if (!is && !on(a, 'confirm')) return fail(`error: no image stream named "${name}" exists, pass --confirm to create and import`);
  if (!from || from === 'build') return fail(`error: the tag "${tag}" does not exist on the image stream - choose an existing tag to import or use the 'tag' command to create a new tag`);
  if (is && one(a, 'from') && !tagsOf(is)[tag] && !on(a, 'confirm')) return fail(`error: the tag "${tag}" does not exist on the image stream - choose an existing tag to import or use the 'tag' command to create a new tag`);
  const ref = pinned(from);
  if (!ref) return fail(`error: tag ${tag} failed: Internal error occurred: ${from}: Get "https://${from.split('/')[0]}/v2/": manifest unknown`);
  const stream = is ?? imageStream(s, ns, name);
  setTag(s, stream, tag, ref, from);
  return ok(`imagestream.image.openshift.io/${name} imported`, '', `Name:                   ${name}`, `Namespace:              ${ns}`, `Tags:                   ${Object.keys(tagsOf(stream)).length}`, '', tag, `  tagged from ${from}`, '', `  * ${ref}`, `      Less than a second ago`);
}

function tag({ s, a, ns }: Ctx): Out {
  const [src, ...dests] = a.pos;
  if (on(a, 'delete')) {
    const [n, t = 'latest'] = (src ?? '').split(':') as [string, string?];
    const is = find(s, 'ImageStream', ns, n);
    if (!is || !tagsOf(is)[t]) return fail(`error: imagestreamtags.image.openshift.io "${src}" not found`);
    delete tagsOf(is)[t];
    return ok(`Deleted tag ${ns}/${src}.`);
  }
  if (!src || !dests.length) return fail('error: you must specify a source reference and at least one destination or at least one tag to delete');
  const local = resolveTag(s, ns, src);
  const ref = local ?? pinned(src);
  if (!ref) return fail(`error: unable to tag: "${src}" must be of the form <stream_name>:<tag> and exist`);
  return ok(...dests.map((d) => {
    const [n, t = 'latest'] = d.split(':') as [string, string?];
    setTag(s, imageStream(s, ns, n), t, ref, src);
    return `Tag ${n}:${t} set to ${local ? `${src.split(':')[0]}@${ref.split('@')[1]}` : src}.`;
  }));
}

function setTriggers({ s, a, ns }: Ctx): Out {
  const ref = a.pos.slice(1).join('/');
  const [type, name] = ref.split('/');
  const o = find(s, { sts: 'StatefulSet', statefulset: 'StatefulSet' }[type ?? ''] ?? 'Deployment', ns, name ?? '');
  if (!o) return fail(`Error from server (NotFound): deployments.apps "${name ?? ''}" not found`);
  const from = one(a, 'from-image');
  const cs = o.spec.template.spec.containers as Json[];
  const container = one(a, 'containers') ?? one(a, 'container') ?? cs[0].name;
  if (!from) {
    const cur = JSON.parse(o.metadata.annotations?.[TRIGGERS] ?? '[]') as Json[];
    return ok('NAME                  TYPE     VALUE                 AUTO', `deployments/${name}  config                         true`, ...cur.map((t) => `deployments/${name}  image    ${t.from.name} (${container})  true`));
  }
  if (!cs.some((c) => c.name === container)) return fail(`error: the specified container "${container}" does not exist in the pod template`);
  if (on(a, 'remove')) delete o.metadata.annotations![TRIGGERS];
  else o.metadata.annotations = { ...o.metadata.annotations, [TRIGGERS]: JSON.stringify([triggerFor(from, container)]) };
  return ok(`deployment.apps/${name} triggers updated`);
}

function newBuild({ s, a, ns }: Ctx): Out {
  if (!on(a, 'binary')) return simFail('en este lab, oc new-build se usa con --binary. Para construir desde Git, usa oc new-app <imagen>~<repositorio>.');
  const name = one(a, 'name');
  if (!name) return fail('error: you must provide a --name when you don\'t specify a source repository or base image');
  imageStream(s, ns, name);
  createObject(s, checkManifest({ apiVersion: 'build.openshift.io/v1', kind: 'BuildConfig', metadata: { name, labels: { build: name } }, spec: { source: { binary: {}, type: 'Binary' }, strategy: { dockerStrategy: {}, type: 'Docker' }, output: { to: { kind: 'ImageStreamTag', name: `${name}:latest` } } } }, name), ns);
  return ok('    * A Docker build using binary input will be created', `      * The resulting image will be pushed to image stream tag "${name}:latest"`, `      * A binary build was created, use 'oc start-build --from-dir' to trigger a new build`, '', '--> Creating resources with label build=' + name + ' ...', `    imagestream.image.openshift.io "${name}" created`, `    buildconfig.build.openshift.io "${name}" created`, '--> Success');
}

const buildLogs = (s: K8sState, b: Obj): string[] => {
  const pod = buildPod(s, b);
  return pod ? (s.rt[pod.metadata.uid]!.containers[0]!.logs ?? []) : [];
};
const finish = (s: K8sState, b: Obj): boolean => advanceUntil(s, () => ['Complete', 'Failed'].includes(buildPhase(s, b)), 120);

function runBuild({ s, a, ns }: Ctx): Out {
  const name = a.pos[0]?.replace(/^(bc|buildconfig)\//, '');
  const bc = name && find(s, 'BuildConfig', ns, name);
  if (!bc) return fail(`Error from server (NotFound): buildconfigs.build.openshift.io "${name ?? ''}" not found`);
  const dir = one(a, 'from-dir');
  const binary = bc.spec.source?.type === 'Binary';
  if (binary && dir === undefined) return fail(`The build ${name} can't be started: it uses binary input. Pass --from-dir.`);
  const path = normalizePath(dir ?? '.');
  const files = Object.fromEntries(Object.entries(s.files).filter(([f]) => !path || f.startsWith(`${path}/`)).map(([f, t]) => [path ? f.slice(path.length + 1) : f, t]));
  const b = startBuild(s, bc, files);
  const lines: TermLine[] = [...(dir !== undefined ? out(`Uploading directory "${dir}" as binary input for the build ...`, '', 'Uploading finished') : []), ...out(`build.build.openshift.io/${b.metadata.name} started`)];
  if (!on(a, 'follow') && !on(a, 'wait')) return { lines, code: 0 };
  finish(s, b);
  const failed = buildPhase(s, b) === 'Failed';
  return { lines: [...lines, ...(on(a, 'follow') ? out(...buildLogs(s, b)) : []), ...(failed ? errLines(`error: the build ${ns}/${b.metadata.name} status is "Failed"`) : [])], code: failed ? 1 : 0 };
}

function adm(c: Ctx, argv: string[]): Out {
  const { s, a, ns, user } = c;
  const [sub, verb, ...rest] = a.pos;
  if (['drain', 'cordon', 'uncordon', 'taint', 'top'].includes(sub ?? '')) return kubectl(s, [sub!, ...argv.slice(argv.indexOf(sub!) + 1)]);
  if (sub === 'policy') {
    if (verb === 'add-scc-to-user' || verb === 'remove-scc-from-user') {
      const [scc, who] = rest;
      const sa = one(a, 'serviceaccount') ?? one(a, 'z');
      const target = sa ?? who;
      if (!scc || !target) return fail('error: you must specify at least two arguments: scc and user, or use -z for a service account');
      if (!isAdmin(user)) return fail(`Error from server (Forbidden): clusterroles.rbac.authorization.k8s.io is forbidden: User "${user}" cannot create resource "clusterroles" in API group "rbac.authorization.k8s.io" at the cluster scope`);
      if (!find(s, 'SecurityContextConstraints', undefined, scc)) return fail(`Error from server (NotFound): securitycontextconstraints.security.openshift.io "${scc}" not found`);
      const name = `system:openshift:scc:${scc}`;
      const prev = find(s, 'RoleBinding', ns, name);
      const subject = sa ? { kind: 'ServiceAccount', name: sa, namespace: ns } : { apiGroup: 'rbac.authorization.k8s.io', kind: 'User', name: who };
      if (verb === 'remove-scc-from-user') {
        if (prev) prev.subjects = (prev.subjects as Json[]).filter((x) => x.name !== target);
        return ok(`clusterrole.rbac.authorization.k8s.io/${name} removed: "${target}"`);
      }
      if (prev) prev.subjects.push(subject);
      else s.objs.push({ apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding', metadata: { name, namespace: ns, uid: `scc-${ns}-${scc}`, created: s.clock, generation: 1 }, roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name }, subjects: [subject] });
      return ok(`clusterrole.rbac.authorization.k8s.io/${name} added: "${target}"`);
    }
    if (verb === 'add-role-to-user') return policyRole(c, rest);
    if (verb === 'who-can') {
      const [v, r] = rest;
      const names = ['ana', 'luis'].filter((u) => can(s, u, { verb: v!, resource: r!, group: r === 'deployments' ? 'apps' : '', namespace: ns }));
      return ok(`resourceaccessreviewresponse.authorization.openshift.io/<unknown>`, '', `Namespace: ${ns}`, `Verb:      ${v}`, `Resource:  ${r}`, '', `Users:  ${['kubeadmin', ...names].join('\n        ')}`);
    }
    return simFail(`adm policy ${verb ?? ''} no está disponible en este lab.`);
  }
  if (sub === 'upgrade') {
    const cv = list(s, 'ClusterVersion')[0]!;
    return ok(`Cluster version is ${cv.status.desired.version}`, '', 'Upstream is unset, so the cluster will use an appropriate default.', `Channel: ${cv.spec.channel} (available channels: ${cv.status.desired.channels.join(', ')})`, '', 'Recommended updates:', '', '  VERSION     IMAGE', ...(cv.status.availableUpdates as Json[]).map((u) => `  ${u.version.padEnd(11)} ${u.image}`));
  }
  return simFail(`oc adm ${sub ?? ''} no está disponible en este lab.`);
}
function policyRole({ s, ns, user }: Ctx, rest: string[]): Out {
  const [role, who] = rest;
  if (!role || !who) return fail('error: you must specify a role and at least one user');
  if (!can(s, user, { verb: 'create', resource: 'rolebindings', group: 'rbac.authorization.k8s.io', namespace: ns })) return fail(`Error from server (Forbidden): rolebindings.rbac.authorization.k8s.io is forbidden: User "${user}" cannot create resource "rolebindings" in API group "rbac.authorization.k8s.io" in the namespace "${ns}"`);
  grantAdmin(s, ns, who, role);
  return ok(`clusterrole.rbac.authorization.k8s.io/${role} added: "${who}"`);
}

const commands: Record<string, Cmd> = {
  login, project, status,
  'new-project': newProject,
  'new-app': newApp,
  'new-build': newBuild,
  'start-build': runBuild,
  'import-image': importImage,
  tag,
  logout: ({ s, user }) => ok(`Logged "${user}" out on "${HOST(s)}"`),
  projects({ s, user }) {
    const mine = projectsOf(s, user);
    if (!mine.length) return ok("You are not a member of any projects. You can request a project to be created with the 'new-project' command.");
    return ok("You have access to the following projects and can switch between them with ' project <projectname>':", '', ...mine.map((p) => `  ${p === s.namespace ? '*' : ' '} ${p}`), '', `Using project "${s.namespace}" on server "${HOST(s)}".`);
  },
  whoami({ s, a, user }) {
    if (on(a, 'show-server')) return ok(HOST(s));
    if (on(a, 'show-console')) return ok(`https://console-openshift-console.${s.cluster.entry.domain}`);
    if (on(a, 'tty') || on(a, 'show-token')) return ok(`sha256~${user}-${openshift.users[user] ?? 'demo'}`);
    return ok(user);
  },
  rsh({ s, a }) {
    const i = a.pos[0] ? 1 : 0;
    const cmd = a.rest ?? a.pos.slice(i);
    return kubectl(s, ['exec', ...(cmd.length ? [] : ['-it']), a.pos[0] ?? '', '--', ...(cmd.length ? cmd : ['/bin/sh'])]);
  },
  policy: (c) => (c.a.pos[0] === 'add-role-to-user' ? policyRole(c, c.a.pos.slice(1)) : simFail(`oc policy ${c.a.pos[0] ?? ''} no está disponible en este lab.`)),
};
const LATER = ['debug', 'process', 'rollback', 'cancel-build', 'secrets', 'registry', 'extract', 'observe', 'image', 'idle', 'sync', 'rsync', 'replace'];
export const ocCommands = [...Object.keys(commands), 'adm', 'get', 'describe', 'apply', 'create', 'delete', 'logs', 'exec', 'expose', 'set', 'scale', 'rollout'].sort();

// Opciones propias de `oc`, que conviven con las de kubectl.
const EXTRA: Record<string, string> = { '-u': 'username', '--username': 'username', '--password': 'password', '--token': 'token', '--server': 'server', '--docker-image': 'docker-image', '--hostname': 'hostname', '--path': 'path', '--from-image': 'from-image', '--from-dir': 'from-dir', '--insecure-policy': 'insecure-policy', '--service': 'service', '-z': 'z', '-e': 'env', '--strategy': 'strategy', '--dest-ca-cert': 'x', '--ca-cert': 'x', '--display-name': 'display-name', '--description': 'description' };
const SWITCHES: Record<string, string> = { '--confirm': 'confirm', '--binary': 'binary', '--show-server': 'show-server', '--show-token': 'show-token', '--show-console': 'show-console', '--insecure-skip-tls-verify': 'x', '--remove': 'remove', '-d': 'delete', '--delete': 'delete', '-F': 'follow', '--auto': 'x', '--suggest': 'x', '--short': 'quiet', '-L': 'x' };

function args(argv: string[], cmd: string): Args {
  const own = new Map<string, string[]>();
  const left: string[] = [];
  const add = (k: string, v: string) => own.set(k, [...(own.get(k) ?? []), v]);
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i]!;
    if (x === '--') {
      left.push(...argv.slice(i));
      break;
    }
    const eq = x.startsWith('--') ? x.indexOf('=') : -1;
    const name = eq > 0 ? x.slice(0, eq) : x;
    if (cmd === 'login' && name === '-p') add('password', argv[++i] ?? '');
    else if (EXTRA[name]) add(EXTRA[name]!, eq > 0 ? x.slice(eq + 1) : (argv[++i] ?? ''));
    else if (SWITCHES[name]) {
      if (x.slice(eq + 1) !== 'false' || eq < 0) add(SWITCHES[name]!, 'true');
    } else left.push(x);
  }
  const a = parseArgs(left, cmd);
  for (const [k, v] of own) a.flags.set(k, v);
  return a;
}

export function oc(s: K8sState, argv: string[], stdin?: string[]): Out {
  let i = 0;
  while (i < argv.length && argv[i]!.startsWith('-')) i += VALUE[argv[i]!] ? 2 : 1;
  const cmd = argv[i];
  if (!cmd || cmd === 'help' || argv[0] === '--help') return ok('OpenShift Client', '', 'Todo lo de kubectl, y además:', `  ${Object.keys(commands).sort().join(', ')}, adm`, '', 'Uso: oc [comando] [opciones]');
  if (LATER.includes(cmd)) return simFail(`oc ${cmd} no está disponible en este lab.`);
  const rest = [...argv.slice(0, i), ...argv.slice(i + 1)];
  const user = currentUser(s);
  try {
    if (commands[cmd] || cmd === 'adm') {
      const a = args(rest, cmd);
      const c: Ctx = { s, a, ns: one(a, 'namespace') ?? s.namespace, user };
      return cmd === 'adm' ? adm(c, argv) : commands[cmd]!(c);
    }
    const first = rest.find((x) => !x.startsWith('-')) ?? '';
    const ctx = (): Ctx => {
      const a = args(rest, cmd);
      return { s, a, ns: one(a, 'namespace') ?? s.namespace, user };
    };
    if (cmd === 'expose' && /^(svc|services?)(\/|$)/.test(first)) {
      const c = ctx();
      const name = first.includes('/') ? first.split('/')[1]! : c.a.pos[1]!;
      return makeRoute(c, name, undefined, one(c.a, 'name') ?? name, 'exposed');
    }
    if (cmd === 'create' && first === 'route') {
      const c = ctx();
      const [, type, name] = c.a.pos;
      if (!['edge', 'passthrough', 'reencrypt'].includes(type ?? '')) return fail('error: must specify one of: edge, passthrough, reencrypt');
      const svc = one(c.a, 'service');
      if (!svc) return fail('error: you need to provide a route name and --service');
      const policy = one(c.a, 'insecure-policy');
      if (policy && !['Allow', 'Redirect', 'None'].includes(policy)) return fail(`The Route "${name}" is invalid: spec.tls.insecureEdgeTerminationPolicy: Invalid value: "${policy}": invalid value for InsecureEdgeTerminationPolicy option, acceptable values are None, Allow, Redirect, or empty`);
      return makeRoute(c, svc.replace(/^(svc|service)\//, ''), { termination: type, ...(policy ? { insecureEdgeTerminationPolicy: policy } : {}) }, name ?? svc, 'created');
    }
    if (cmd === 'set' && first === 'triggers') return setTriggers(ctx());
    if (cmd === 'logs' && /^(bc|buildconfig|build)(\/|$)/.test(rest.find((x) => !x.startsWith('-')) ?? '')) {
      const c = ctx();
      const [t, n] = c.a.pos[0]!.includes('/') ? c.a.pos[0]!.split('/') : [c.a.pos[0], c.a.pos[1]];
      const b = t === 'build' ? find(s, 'Build', c.ns, n!) : list(s, 'Build', c.ns).filter((x) => x.metadata.labels?.buildconfig === n).at(-1);
      if (!b) return fail(`Error from server (NotFound): ${t === 'build' ? 'builds' : 'buildconfigs'}.build.openshift.io "${n}" not found`);
      if (on(c.a, 'follow')) finish(s, b);
      return ok(...buildLogs(s, b));
    }
    const r = kubectl(s, argv, stdin);
    return r.lines[0]?.text.startsWith('error: unknown command') ? fail(`error: unknown command "${cmd}" for "oc"\nRun 'oc --help' for usage.`) : r;
  } catch (e) {
    if (e instanceof KubeError || e instanceof UsageError) return fail(e.message.replace(/'kubectl /g, "'oc "));
    throw e;
  }
}

// Los pasos de un pipeline que llaman a `oc` actúan sobre el mismo clúster.
setStepRunner((s, line, ns) => {
  const argv = line.match(/"[^"]*"|'[^']*'|\S+/g)!.map((x) => x.replace(/^["']|["']$/g, ''));
  const r = kubectl(s, [argv[1]!, '-n', ns, ...argv.slice(2)]);
  return { text: r.lines.map((l) => l.text), code: r.code };
});
