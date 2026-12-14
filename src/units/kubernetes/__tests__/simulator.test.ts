/** Reglas del clúster simulado y mensajes literales que cita el contenido (kubernetes-spec §4.11). */
import { describe, expect, it } from 'vitest';
import { list, type K8sState } from '../state';
import { kubernetesSimulator as sim } from '../index';
import { isDue } from '../workloads';

const deployment = (name: string, image: string, replicas = 1, extra = ''): string =>
  `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ${name}\nspec:\n  replicas: ${replicas}\n  selector:\n    matchLabels:\n      app: ${name}\n  template:\n    metadata:\n      labels:\n        app: ${name}\n    spec:\n      containers:\n        - name: ${name}\n          image: ${image}\n${extra}`;
const pod = (body: string): string => `apiVersion: v1\nkind: Pod\nmetadata:\n  name: web\nspec:\n  containers:\n${body}`;

function lab(setup: unknown = null, files: Record<string, string> = {}) {
  const state = sim.createState(setup, files);
  return { state, sh: (line: string): string => sim.run(state, line).lines.map((l) => l.text).join('\n') };
}
const workload = (s: K8sState, arg: object): boolean => sim.checks.workload!(s, arg);
const apply = (yaml: string): string => lab(null, { 'f.yaml': yaml }).sh('kubectl apply -f f.yaml');

describe('determinismo y convergencia', () => {
  it('los mismos comandos dan la misma salida', () => {
    const go = () => {
      const { sh } = lab({ manifests: [deployment('web', 'nginx:1.27', 3)] });
      return [sh('kubectl get pods -o wide'), sh('kubectl set image deploy/web web=nginx:1.28'), sh('kubectl rollout status deploy/web'), sh('kubectl get rs')];
    };
    expect(go()).toEqual(go());
  });
  it('aplicar dos veces no cambia nada ni crea Pods', () => {
    const { state, sh } = lab(null, { 'd.yaml': deployment('web', 'nginx:1.27', 2) });
    sh('kubectl apply -f d.yaml');
    sh('kubectl get pods');
    const before = list(state, 'Pod', 'default').map((p) => p.metadata.name);
    expect(sh('kubectl apply -f d.yaml')).toBe('deployment.apps/web unchanged');
    expect(list(state, 'Pod', 'default').map((p) => p.metadata.name)).toEqual(before);
  });
  it('apply respeta lo que cambió otro y pisa lo que declara el fichero', () => {
    const { state, sh } = lab(null, { 'd.yaml': deployment('web', 'nginx:1.27', 2) });
    sh('kubectl apply -f d.yaml');
    sh('kubectl set env deploy/web NIVEL=debug');
    sh('kubectl scale deploy/web --replicas=5');
    expect(sh('kubectl apply -f d.yaml')).toBe('deployment.apps/web configured');
    sh('kubectl rollout status deploy/web');
    expect(list(state, 'Pod', 'default')).toHaveLength(2);
    expect(workload(state, { name: 'web', ready: 2, env: { NIVEL: 'debug' } })).toBe(true);
  });
});

describe('Deployments', () => {
  it('un rollout que no arranca mantiene los Pods viejos atendiendo y no cuenta como listo', () => {
    const { state, sh } = lab({ manifests: [deployment('web', 'nginx:1.27', 3), deployment('web', 'nginx:1.72', 3)] });
    expect(sh('kubectl get deploy web')).toContain('3/3');
    expect(workload(state, { name: 'web', ready: 1 })).toBe(false);
    expect(sh('kubectl rollout status deploy/web --timeout=10s')).toContain('error: timed out waiting for the condition');
    sh('kubectl rollout undo deploy/web');
    expect(sh('kubectl rollout status deploy/web')).toContain('successfully rolled out');
    expect(workload(state, { name: 'web', ready: 3, image: 'nginx:1.27' })).toBe(true);
  });
  it('durante una actualización nunca hay menos Pods listos que los pedidos', () => {
    const { state, sh } = lab({ manifests: [deployment('web', 'nginx:1.27', 4)] });
    sim.run(state, 'kubectl set image deploy/web web=nginx:1.28');
    for (let i = 0; i < 6; i++) expect(Number(/(\d)\/4/.exec(sh('kubectl get deploy web'))![1])).toBeGreaterThanOrEqual(3);
  });
  it('rollout status enseña el avance', () => {
    const { sh } = lab({ manifests: [deployment('web', 'nginx:1.27', 3)] });
    sh('kubectl set image deploy/web web=nginx:1.28');
    expect(sh('kubectl rollout status deploy/web')).toMatch(/^Waiting for deployment "web" rollout to finish[\s\S]*successfully rolled out$/);
  });
  it('un Pod al que le cambian la label sale del grupo y se repone', () => {
    const { state, sh } = lab({ manifests: [deployment('web', 'nginx:1.27', 2)] });
    sh(`kubectl label pod ${list(state, 'Pod', 'default')[0]!.metadata.name} app=otra --overwrite`);
    expect(list(state, 'Pod', 'default')).toHaveLength(3);
  });
  it('un Pod suelto no vuelve', () => {
    const { sh } = lab();
    sh('kubectl run web --image=nginx:1.27');
    sh('kubectl delete pod web');
    expect(sh('kubectl get pods')).toBe('No resources found in default namespace.');
  });
});

describe('kubelet', () => {
  it('CrashLoopBackOff con espera creciente y logs del contenedor anterior', () => {
    const { sh } = lab({ manifests: [deployment('api', 'ghcr.io/acme/api:2.0')] });
    expect(sh('kubectl get pods')).toContain('CrashLoopBackOff');
    expect(sh('kubectl logs deploy/api --previous')).toContain('falta la variable de entorno DATABASE_URL');
  });
  it('la dependencia tiene que existir y estar lista', () => {
    const { sh } = lab({ manifests: [deployment('api', 'ghcr.io/acme/api:2.0')] });
    sh('kubectl set env deploy/api DATABASE_URL=postgres://db:5432/x');
    sh('kubectl get pods');
    expect(sh('kubectl logs deploy/api')).toContain('getaddrinfo ENOTFOUND db');
    sh('kubectl create service clusterip db --tcp=5432');
    for (let i = 0; i < 8; i++) sh('sleep 1');
    expect(sh('kubectl logs deploy/api')).toContain('ECONNREFUSED');
  });
  it('superar el límite de memoria es OOMKilled, 137', () => {
    const limits = (m: string) => `          resources:\n            limits:\n              memory: ${m}\n`;
    expect(lab({ manifests: [deployment('inf', 'ghcr.io/acme/informes:1.0', 1, limits('128Mi'))] }).sh('kubectl describe pod -l app=inf')).toMatch(/Reason: +OOMKilled\n +Exit Code: +137/);
    expect(lab({ manifests: [deployment('inf', 'ghcr.io/acme/informes:1.0', 1, limits('512Mi'))] }).sh('kubectl get pods')).toContain('Running');
  });
  it('una liveness con prisa mata la app; la startup le da tiempo; la readiness la saca del Service', () => {
    const probe = (kind: string, more = '') => `          ${kind}:\n            httpGet:\n              path: /healthz\n              port: 3000\n            periodSeconds: 5\n${more}`;
    const slow = lab({ manifests: [deployment('cat', 'ghcr.io/acme/catalogo:1.0', 1, probe('livenessProbe'))] });
    expect(slow.sh('kubectl get events')).toContain('failed liveness probe, will be restarted');
    const fine = lab({ manifests: [deployment('cat', 'ghcr.io/acme/catalogo:1.0', 1, probe('livenessProbe') + probe('startupProbe', '            failureThreshold: 30\n'))] });
    expect(fine.sh('kubectl get pods')).toMatch(/1\/1 +Running +0/);
    const wrong = lab({ manifests: [deployment('web', 'nginx:1.27', 1, probe('readinessProbe'))] });
    expect(wrong.sh('kubectl get pods')).toMatch(/0\/1 +Running +0/);
    wrong.sh('kubectl expose deploy web --port=80');
    expect(sim.checks.endpoints!(wrong.state, { service: 'web', min: 1 })).toBe(false);
  });
  it('un ConfigMap que falta bloquea el Pod hasta que se crea', () => {
    const { sh } = lab({ manifests: [deployment('web', 'nginx:1.27', 1, '          envFrom:\n            - configMapRef:\n                name: cfg\n')] });
    expect(sh('kubectl get pods')).toContain('CreateContainerConfigError');
    sh('kubectl create configmap cfg --from-literal=A=1');
    expect(sh('kubectl get pods')).toContain('1/1');
  });
  it('cambiar un ConfigMap no cambia las variables de los Pods en marcha', () => {
    const { state, sh } = lab({ manifests: ['apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: cfg\ndata:\n  A: "1"\n', deployment('web', 'nginx:1.27', 1, '          envFrom:\n            - configMapRef:\n                name: cfg\n')] });
    sh(`kubectl patch configmap cfg -p '{"data":{"A":"2"}}'`);
    sh('kubectl get pods');
    expect(workload(state, { name: 'web', env: { A: '1' } })).toBe(true);
    sh('kubectl rollout restart deploy/web');
    sh('kubectl rollout status deploy/web');
    expect(workload(state, { name: 'web', env: { A: '2' } })).toBe(true);
  });
});

describe('scheduler', () => {
  it('cuenta los motivos por los que un Pod no cabe', () => {
    const { sh } = lab({ manifests: [deployment('web', 'nginx:1.27', 1, '          resources:\n            requests:\n              cpu: "8"\n')] });
    expect(sh('kubectl get pods')).toContain('Pending');
    expect(sh('kubectl describe pod -l app=web')).toMatch(/0\/3 nodes are available: 1 node\(s\) had untolerated taint\(s\), 2 Insufficient cpu/);
  });
});

describe('red', () => {
  const api = [deployment('api', 'ghcr.io/acme/api:1.0', 2), 'apiVersion: v1\nkind: Service\nmetadata:\n  name: api\nspec:\n  selector:\n    app: api\n  ports:\n    - port: 80\n      targetPort: 3000\n'];
  const from = (cmd: string) => `kubectl run t --rm -it --restart=Never --image=curlimages/curl -- ${cmd}`;
  it('por nombre desde dentro, pero no desde fuera', () => {
    const { sh } = lab({ manifests: api });
    expect(sh(from('curl http://api'))).toContain('{"status":"ok"}');
    expect(sh('curl http://api')).toBe('curl: (6) Could not resolve host: api');
  });
  it('distingue un nombre que no existe de un Service sin nadie detrás', () => {
    const { sh } = lab({ manifests: api });
    expect(sh(from('curl http://apis'))).toContain('Could not resolve host: apis');
    sh('kubectl scale deploy/api --replicas=0');
    expect(sh(from('nslookup api'))).toContain('api.default.svc.cluster.local');
    expect(sh(from('curl http://api'))).toContain('Connection refused');
  });
  it('un targetPort equivocado rechaza la conexión', () => {
    const { sh } = lab({ manifests: [api[0], api[1]!.replace('3000', '80')] });
    expect(sh(from('curl http://api'))).toContain('Connection refused');
  });
});

describe('volúmenes y almacenamiento', () => {
  const pvc = (name: string, extra = '', mode = 'ReadWriteOnce', size = '1Gi') => `apiVersion: v1\nkind: PersistentVolumeClaim\nmetadata:\n  name: ${name}\nspec:\n${extra}  accessModes: [${mode}]\n  resources:\n    requests:\n      storage: ${size}\n`;
  const uses = (name: string, volume: string) => `apiVersion: v1\nkind: Pod\nmetadata:\n  name: ${name}\nspec:\n  volumes:\n    - name: v\n${volume}  containers:\n    - name: c\n      image: ghcr.io/acme/herramientas:1.0\n      volumeMounts:\n        - name: v\n          mountPath: /datos\n`;
  const claim = (name: string) => `      persistentVolumeClaim:\n        claimName: ${name}\n`;

  it('un emptyDir se pierde con el Pod y un PVC no', () => {
    const { sh } = lab(null, { 'p.yaml': pvc('d'), 'a.yaml': uses('a', claim('d')), 'b.yaml': uses('b', '      emptyDir: {}\n') });
    sh('kubectl apply -f .');
    sh('kubectl get pods');
    for (const p of ['a', 'b']) sh(`kubectl exec ${p} -- sh -c 'echo hola > /datos/x'`);
    expect(sh('kubectl exec b -- cat /datos/x')).toBe('hola');
    sh('kubectl delete pod a b');
    sh('kubectl apply -f .');
    sh('kubectl get pods');
    expect(sh('kubectl exec a -- cat /datos/x')).toBe('hola');
    expect(sh('kubectl exec b -- cat /datos/x')).toContain('No such file or directory');
  });
  it('lo que no está en un volumen se pierde al reiniciar el contenedor', () => {
    const { state, sh } = lab({ manifests: [uses('a', '      emptyDir: {}\n')] });
    sh("kubectl exec a -- sh -c 'echo 1 > /tmp/x; echo 1 > /datos/x'");
    const c = Object.values(state.rt).find((r) => !r.fixed)!.containers[0]!;
    c.death = { at: 0, code: 1, reason: 'Error', logs: [] };
    sh('kubectl get pods');
    sh('kubectl get pods');
    expect(sh('kubectl exec a -- ls /tmp')).toBe('');
    expect(sh('kubectl exec a -- ls /datos')).toBe('x');
  });
  it('WaitForFirstConsumer espera al Pod, y una clase que no existe no espera a nadie', () => {
    const { sh } = lab(null, { 'p.yaml': pvc('d'), 'a.yaml': uses('a', claim('d')), 'gp3.yaml': pvc('g', '  storageClassName: gp3\n') });
    sh('kubectl apply -f p.yaml -f gp3.yaml');
    expect(sh('kubectl describe pvc d')).toContain('waiting for first consumer to be created before binding');
    expect(sh('kubectl describe pvc g')).toContain('storageclass.storage.k8s.io "gp3" not found');
    sh('kubectl apply -f a.yaml');
    expect(sh('kubectl get pvc')).toMatch(/d +Bound[\s\S]*g +Pending/);
    expect(sh('kubectl get pv')).toMatch(/RWO +Delete +Bound +default\/d +standard/);
  });
  it('un PVC no cambia de clase, no encoge y no se borra mientras se usa', () => {
    const { sh } = lab({ manifests: [pvc('d') + '---\n' + uses('a', claim('d'))] }, { 'c.yaml': pvc('d', '  storageClassName: gp3\n'), 's.yaml': pvc('d', '', 'ReadWriteOnce', '500Mi') });
    expect(sh('kubectl apply -f c.yaml')).toContain('spec is immutable after creation except resources.requests');
    expect(sh('kubectl apply -f s.yaml')).toContain('field can not be less than previous value');
    sh('kubectl delete pvc d');
    expect(sh('kubectl get pvc')).toContain('Terminating');
    sh('kubectl delete pod a');
    expect(sh('kubectl get pvc')).toContain('No resources found');
    expect(sh('kubectl get pv')).toContain('No resources found');
  });
  it('nginx sirve lo que haya en el volumen que tapa su carpeta', () => {
    const y = `apiVersion: v1\nkind: Pod\nmetadata:\n  name: w\nspec:\n  volumes:\n    - name: v\n      emptyDir: {}\n  containers:\n    - name: n\n      image: nginx:1.27\n      volumeMounts:\n        - name: v\n          mountPath: /usr/share/nginx/html\n`;
    const { sh } = lab({ manifests: [y] });
    expect(sh('kubectl exec w -- curl -I localhost')).toContain('403 Forbidden');
    sh("kubectl exec w -- sh -c 'echo mio > /usr/share/nginx/html/index.html'");
    expect(sh('kubectl exec w -- curl localhost')).toBe('mio');
  });
});

describe('StatefulSet, DaemonSet, Job y CronJob', () => {
  const sts = (replicas: number, image = 'redis:7') => `apiVersion: v1\nkind: Service\nmetadata:\n  name: db\nspec:\n  clusterIP: None\n  selector:\n    app: db\n  ports:\n    - port: 6379\n---\napiVersion: apps/v1\nkind: StatefulSet\nmetadata:\n  name: db\nspec:\n  serviceName: db\n  replicas: ${replicas}\n  selector:\n    matchLabels:\n      app: db\n  template:\n    metadata:\n      labels:\n        app: db\n    spec:\n      containers:\n        - name: db\n          image: ${image}\n          volumeMounts:\n            - name: d\n              mountPath: /data\n  volumeClaimTemplates:\n    - metadata:\n        name: d\n      spec:\n        accessModes: [ReadWriteOnce]\n        resources:\n          requests:\n            storage: 1Gi\n`;
  const job = (policy: string, command: string, extra = '') => `apiVersion: batch/v1\nkind: Job\nmetadata:\n  name: j\nspec:\n${extra}  template:\n    spec:\n      restartPolicy: ${policy}\n      containers:\n        - name: c\n          image: busybox:1.36\n          command: ["sh", "-c", "${command}"]\n`;

  it('un StatefulSet que falla en db-0 no crea db-1', () => {
    const { sh } = lab({ manifests: [sts(3, 'redis:99')] });
    expect(sh('kubectl get pods --no-headers').split('\n')).toHaveLength(1);
  });
  it('al reducir copias se quedan los PVC, y al volver a subir se recuperan', () => {
    const { sh } = lab({ manifests: [sts(2)] });
    sh("kubectl exec db-1 -- sh -c 'echo uno > /data/x'");
    sh('kubectl scale sts db --replicas=1');
    expect(sh('kubectl get pvc')).toContain('d-db-1');
    sh('kubectl scale sts db --replicas=2');
    sh('kubectl rollout status sts/db');
    expect(sh('kubectl exec db-1 -- cat /data/x')).toBe('uno');
  });
  it('un Service headless resuelve a los Pods, y cada uno tiene nombre', () => {
    const { state, sh } = lab({ manifests: [sts(2)] });
    const ip = (n: string) => state.rt[list(state, 'Pod', 'default').find((p) => p.metadata.name === n)!.metadata.uid]!.ip!;
    const all = sh('kubectl run t --rm -it --restart=Never --image=busybox:1.36 -- nslookup db');
    expect([ip('db-0'), ip('db-1')].every((x) => all.includes(x))).toBe(true);
    expect(sh('kubectl run t --rm -it --restart=Never --image=busybox:1.36 -- nslookup db-1.db')).toContain(ip('db-1'));
  });
  it('el DaemonSet llega al plano de control solo con su toleration', () => {
    const ds = (tol: string) => `apiVersion: apps/v1\nkind: DaemonSet\nmetadata:\n  name: a\nspec:\n  selector:\n    matchLabels:\n      app: a\n  template:\n    metadata:\n      labels:\n        app: a\n    spec:\n${tol}      containers:\n        - name: a\n          image: ghcr.io/acme/agente-logs:1.0\n`;
    const { sh } = lab({ manifests: [ds('')] }, { 'a.yaml': ds('      tolerations:\n        - operator: Exists\n') });
    expect(sh('kubectl get ds a --no-headers')).toMatch(/^a +2 +2 +2/);
    sh('kubectl apply -f a.yaml');
    sh('kubectl rollout status ds/a');
    expect(sh('kubectl get ds a --no-headers')).toMatch(/^a +3 +3 +3 +3/);
  });
  it('un Job reintenta hasta su límite: con Never deja un Pod por intento', () => {
    const { sh } = lab({ manifests: [job('Never', 'exit 1', '  backoffLimit: 2\n')] });
    expect(sh('kubectl get pods --no-headers').split('\n')).toHaveLength(3);
    expect(sh('kubectl get job j')).toMatch(/Failed +0\/1/);
    expect(sh('kubectl describe job j')).toContain('Job has reached the specified backoff limit');
  });
  it('un Deployment con una tarea que termina bien acaba en CrashLoopBackOff', () => {
    expect(lab({ manifests: [deployment('t', 'ghcr.io/acme/copias:1.0')] }).sh('kubectl get pods')).toContain('CrashLoopBackOff');
  });
  it('un CronJob lanza un Job cuando llega su minuto y guarda los tres últimos', () => {
    const { sh } = lab();
    sh('kubectl create cronjob c --image=busybox:1.36 --schedule="*/1 * * * *" -- date');
    for (let i = 0; i < 5; i++) sh('kubectl get jobs -w');
    expect(sh('kubectl get jobs --no-headers').split('\n')).toHaveLength(3);
    expect(sh('kubectl get cj c')).not.toContain('<none>     False     0        <none>');
  });
  it.each([
    ['0 3 * * *', '2026-12-14T03:00:00Z', true],
    ['30 2 * * *', '2026-12-14T02:30:00Z', true],
    ['*/15 * * * *', '2026-12-14T09:45:00Z', true],
    ['0 8 * * 1', '2026-12-14T08:00:00Z', true],
    ['0 8 * * 1', '2026-12-15T08:00:00Z', false],
    ['0 8 1 * mon', '2026-12-14T08:00:00Z', true],
  ])('horario %s a las %s: %s', (schedule, when, due) => expect(isDue(schedule, undefined, Date.parse(when))).toBe(due));
  it('timeZone desplaza el horario', () => expect(isDue('0 3 * * *', 'Europe/Madrid', Date.parse('2026-12-14T02:00:00Z'))).toBe(true));
  it('restartPolicy: Always no vale en un Job', () => expect(apply(job('Always', 'exit 0'))).toContain('spec.template.spec.restartPolicy: Required value: valid values: "OnFailure", "Never"'));
});

describe('mensajes literales que cita el contenido', () => {
  it.each([
    ['kind: pod', pod('    - name: web\n      image: nginx:1.27\n').replace('kind: Pod', 'kind: pod'), 'no matches for kind "pod" in version "v1"'],
    ['lista sin guion', pod('    name: web\n    image: nginx:1.27\n'), 'cannot unmarshal object into Go struct field'],
    ['selector', deployment('web', 'nginx:1.27').replace('        app: web', '        app: tienda'), '`selector` does not match template `labels`'],
    ['campo inventado', deployment('web', 'nginx:1.27').replace('replicas', 'replica'), 'strict decoding error: unknown field "spec.replica"'],
    ['límite menor que la request', deployment('web', 'nginx:1.27', 1, '          resources:\n            requests:\n              memory: 64Mi\n            limits:\n              memory: 256m\n'), 'must be less than or equal to memory limit'],
  ])('%s', (_n, yaml, message) => expect(apply(yaml)).toContain(message));

  it.each([
    ['kubectl get pods', 'No resources found in default namespace.'],
    ['kubectl get deploy web', 'Error from server (NotFound): deployments.apps "web" not found'],
    ['kubectl get pod1', 'error: the server doesn\'t have a resource type "pod1"'],
    ['kubectl create namespace default', 'Error from server (AlreadyExists): namespaces "default" already exists'],
    ['oc get pods', 'bash: oc: command not found'],
  ])('%s', (cmd, message) => expect(lab().sh(cmd)).toBe(message));

  it('label repetida', () => {
    const { sh } = lab({ manifests: ['apiVersion: v1\nkind: Pod\nmetadata:\n  name: web-2\n  labels:\n    entorno: pruebas\nspec:\n  containers:\n    - name: web\n      image: nginx:1.27\n'] });
    expect(sh('kubectl label pod web-2 entorno=prod')).toBe("error: 'entorno' already has a value (pruebas), and --overwrite is false");
  });
  it('lo que aún no está se dice, no se finge', () => {
    expect(lab().sh('kubectl get hpa')).toMatch(/^\(simulación\)/);
    expect(lab().sh('kubectl edit deploy web')).toMatch(/^\(simulación\)/);
  });
});
