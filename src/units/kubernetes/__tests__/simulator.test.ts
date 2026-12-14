/** Reglas del clúster simulado y mensajes literales que cita el contenido (kubernetes-spec §4.11). */
import { describe, expect, it } from 'vitest';
import { list, type K8sState } from '../state';
import { kubernetesSimulator as sim } from '../index';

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
    expect(lab().sh('kubectl get pvc')).toMatch(/^\(simulación\)/);
    expect(lab().sh('kubectl edit deploy web')).toMatch(/^\(simulación\)/);
  });
});
