/** Reglas de los módulos 6 a 12: entrada, seguridad, escalado, entrega y OpenShift (kubernetes-spec §4.11). */
import { describe, expect, it } from 'vitest';
import { Templates } from '../gotemplate';
import { kubernetesSimulator as sim } from '../index';

const dep = (name: string, image: string, replicas = 1, extra = '', podSpec = ''): string =>
  `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ${name}\nspec:\n  replicas: ${replicas}\n  selector:\n    matchLabels:\n      app: ${name}\n  template:\n    metadata:\n      labels:\n        app: ${name}\n    spec:\n${podSpec}      containers:\n        - name: ${name}\n          image: ${image}\n${extra}`;
const svc = (name: string, port = 80, target = port): string => `---\napiVersion: v1\nkind: Service\nmetadata:\n  name: ${name}\nspec:\n  selector:\n    app: ${name}\n  ports:\n    - port: ${port}\n      targetPort: ${target}\n`;

function lab(setup: unknown = null, files: Record<string, string> = {}) {
  const state = sim.createState(setup, files);
  return { state, sh: (line: string): string => sim.run(state, line).lines.map((l) => l.text).join('\n') };
}

describe('entrada de tráfico', () => {
  const web = { manifests: [dep('web', 'nginx:1.27') + svc('web')] };
  it('sin clase, un Ingress no hace nada; con ella, 404 es «sin regla» y 503, «sin nadie detrás»', () => {
    const { sh } = lab(web);
    sh('kubectl create ingress t --rule="t.example.com/*=web:80"');
    expect(sh('curl http://t.example.com')).toContain('404');
    sh(`kubectl patch ingress t -p '{"spec":{"ingressClassName":"haproxy"}}'`);
    expect(sh('curl http://t.example.com')).toContain('Welcome to nginx');
    expect(sh('curl http://otro.example.com')).toContain('404');
    expect(sh('curl https://t.example.com')).toContain('self-signed certificate');
    sh('kubectl scale deploy/web --replicas=0');
    expect(sh('curl -I http://t.example.com')).toContain('503');
  });
  it('una HTTPRoute 90/10 manda una de cada diez peticiones al segundo Service', () => {
    const color = (v: string) => dep(v, 'ghcr.io/acme/colores:1.0', 1, `          env:\n            - name: COLOR\n              value: ${v}\n`) + svc(v, 80, 8080);
    const gw = 'apiVersion: gateway.networking.k8s.io/v1\nkind: Gateway\nmetadata:\n  name: g\nspec:\n  gatewayClassName: envoy\n  listeners:\n    - name: http\n      port: 80\n      protocol: HTTP\n---\napiVersion: gateway.networking.k8s.io/v1\nkind: HTTPRoute\nmetadata:\n  name: r\nspec:\n  parentRefs:\n    - name: g\n  hostnames: [c.example.com]\n  rules:\n    - backendRefs:\n        - name: azul\n          port: 80\n          weight: 90\n        - name: verde\n          port: 80\n          weight: 10\n';
    const { sh } = lab({ manifests: [color('azul'), color('verde'), gw] });
    const got = Array.from({ length: 20 }, () => sh('curl http://c.example.com'));
    expect(got.filter((x) => x.includes('verde'))).toHaveLength(2);
  });
});

describe('seguridad', () => {
  it('RBAC: sin permiso hay Forbidden, y un binding solo vale en su namespace', () => {
    const { sh } = lab({ namespace: 't', manifests: [dep('web', 'nginx:1.27')] });
    expect(sh('kubectl get pods --as=ana')).toBe('Error from server (Forbidden): pods is forbidden: User "ana" cannot list resource "pods" in API group "" in the namespace "t"');
    sh('kubectl create rolebinding v --clusterrole=view --user=ana');
    expect(sh('kubectl get pods --as=ana')).toContain('Running');
    expect(sh('kubectl get pods --as=ana -n default')).toContain('Forbidden');
    expect(sh('kubectl get secrets --as=ana')).toContain('Forbidden');
    expect(sh('kubectl delete deploy web --as=ana')).toContain('cannot delete resource "deployments"');
    expect(sh('kubectl auth can-i list pods --as=ana')).toBe('yes');
  });
  it('runAsNonRoot con una imagen root no arranca, y el disco de solo lectura se nota en los logs', () => {
    const sc = (x: string) => `          securityContext:\n            ${x}\n`;
    const { sh } = lab({ manifests: [dep('a', 'nginx:1.27', 1, sc('runAsNonRoot: true')) + '---\n' + dep('b', 'nginx:1.27', 1, sc('readOnlyRootFilesystem: true'))] });
    expect(sh('kubectl get pods -l app=a')).toContain('CreateContainerConfigError');
    expect(sh('kubectl describe pod -l app=a')).toContain('container has runAsNonRoot and image will run as root');
    expect(sh('kubectl logs deploy/b')).toContain('Read-only file system');
  });
  it('Pod Security rechaza al ReplicaSet, no al Deployment, y no toca lo que ya corre', () => {
    const { sh } = lab({ namespace: 't', manifests: [dep('vieja', 'nginx:1.27')] }, { 'd.yaml': dep('api', 'ghcr.io/acme/api:1.0') });
    expect(sh('kubectl label ns t pod-security.kubernetes.io/enforce=restricted')).toContain('existing pods in namespace "t" violate');
    expect(sh('kubectl apply -f d.yaml')).toBe('deployment.apps/api created');
    expect(sh('kubectl get pods')).not.toContain('api-');
    expect(sh('kubectl get pods')).toContain('vieja-');
    expect(sh('kubectl describe rs -l app=api')).toContain('violates PodSecurity "restricted:latest"');
  });
  it('NetworkPolicy: lo bloqueado acaba en timeout, y sin el puerto 53 no hay DNS', () => {
    const tools = 'apiVersion: v1\nkind: Pod\nmetadata:\n  name: a\nspec:\n  containers:\n    - name: a\n      image: ghcr.io/acme/herramientas:1.0\n';
    const policy = (egress: string) => `apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata:\n  name: p\nspec:\n  podSelector: {}\n  policyTypes: [Egress]\n${egress}`;
    const { sh } = lab({ manifests: [dep('api', 'ghcr.io/acme/api:1.0') + svc('api', 3000), tools] }, { 'p.yaml': policy(''), 'dns.yaml': policy('  egress:\n    - ports:\n        - port: 53\n          protocol: UDP\n') });
    expect(sh('kubectl exec a -- nc -zv api 3000')).toContain('succeeded');
    sh('kubectl apply -f p.yaml');
    expect(sh('kubectl exec a -- nslookup api')).toContain('no servers could be reached');
    sh('kubectl apply -f dns.yaml');
    expect(sh('kubectl exec a -- nslookup api')).toContain('api.default.svc');
    expect(sh('kubectl exec a -- nc -zv api 3000')).toContain('timed out');
  });
});

describe('escalado y nodos', () => {
  const cpu = '          resources:\n            requests:\n              cpu: 100m\n';
  it('el HPA aplica la fórmula, respeta el máximo y no sabe nada sin requests', () => {
    const { sh } = lab({ load: { api: 180, sin: 180 }, manifests: [dep('api', 'ghcr.io/acme/api:1.0', 1, cpu) + '---\n' + dep('sin', 'nginx:1.27')] });
    sh('kubectl autoscale deploy api --cpu=60% --max=2');
    sh('kubectl autoscale deploy sin --cpu=60% --max=5');
    const t = sh('kubectl get hpa -w');
    expect(t).toMatch(/api +Deployment\/api +cpu: 90%\/60% +1 +2 +2/);
    expect(t).toContain('cpu: <unknown>/60%');
    expect(sh('kubectl describe hpa sin')).toContain('missing request for cpu');
  });
  it('drain respeta el PDB y se queda reintentando si no hay margen', () => {
    const pdb = 'apiVersion: policy/v1\nkind: PodDisruptionBudget\nmetadata:\n  name: web\nspec:\n  minAvailable: 2\n  selector:\n    matchLabels:\n      app: web\n';
    const { sh } = lab({ manifests: [dep('web', 'nginx:1.27', 2) + '---\n' + pdb] });
    expect(sh('kubectl drain worker-1')).toContain('--ignore-daemonsets to ignore');
    expect(sh('kubectl drain worker-1 --ignore-daemonsets --timeout=10s')).toContain("Cannot evict pod as it would violate the pod's disruption budget.");
    sh('kubectl delete pdb web');
    expect(sh('kubectl drain worker-1 --ignore-daemonsets')).toContain('node/worker-1 drained');
    expect(sh('kubectl get nodes')).toContain('Ready,SchedulingDisabled');
  });
  it('la antiaffinity obligatoria deja en Pending lo que no cabe', () => {
    const anti = '      affinity:\n        podAntiAffinity:\n          requiredDuringSchedulingIgnoredDuringExecution:\n            - labelSelector:\n                matchLabels:\n                  app: web\n              topologyKey: kubernetes.io/hostname\n';
    const { sh } = lab({ manifests: [dep('web', 'nginx:1.27', 3, '', anti)] });
    expect(sh('kubectl get pods --no-headers').match(/Pending/g)).toHaveLength(1);
    expect(sh('kubectl get events')).toContain("2 node(s) didn't match pod anti-affinity rules");
  });
});

describe('Kustomize y Helm', () => {
  const chart = { 'c/Chart.yaml': 'apiVersion: v2\nname: c\nversion: 0.1.0\n', 'c/values.yaml': 'n: 1\ntag: "1.27"\n', 'c/templates/d.yaml': dep('{{ .Release.Name }}', 'nginx:{{ .Values.tag }}').replace('replicas: 1', 'replicas: {{ .Values.n }}') };
  it('el ConfigMap generado lleva hash y el Deployment apunta a él', () => {
    const { sh } = lab(null, { 'b/d.yaml': dep('web', 'nginx:1.27', 1, '          envFrom:\n            - configMapRef:\n                name: cfg\n'), 'b/kustomization.yaml': 'resources: [d.yaml]\nconfigMapGenerator:\n  - name: cfg\n    literals: [A=1]\n' });
    const name = /name: (cfg-\w{10})/.exec(sh('kubectl kustomize b'))![1]!;
    sh('kubectl apply -k b');
    expect(sh('kubectl get cm')).toContain(name);
    expect(sh('kubectl get pods')).toContain('Running');
  });
  it('un upgrade con valores nuevos olvida los anteriores; sin valores, los conserva', () => {
    const { sh } = lab(null, chart);
    sh('helm install w ./c --set n=3');
    sh('helm upgrade w ./c');
    expect(sh('kubectl get deploy w -o jsonpath={.spec.replicas}')).toBe('3');
    sh('helm upgrade w ./c --set tag=1.28');
    expect(sh('kubectl get deploy w -o jsonpath={.spec.replicas}')).toBe('1');
  });
  it('sin --wait, deployed no significa que funcione; con rollback-on-failure vuelve solo', () => {
    const { sh } = lab(null, chart);
    sh('helm install w ./c --wait');
    expect(sh('helm upgrade w ./c --set tag=9')).toContain('STATUS: deployed');
    sh('helm rollback w 1');
    expect(sh('helm upgrade w ./c --set tag=9 --rollback-on-failure --timeout 15s')).toContain('has been rolled back due to rollback-on-failure being set');
    expect(sh('helm history w')).toMatch(/4 .*failed[\s\S]*5 .*deployed/);
    expect(sh('helm upgrade w ./c --atomic')).toContain('Flag --atomic has been deprecated');
  });
  it('errores de plantilla claros', () => {
    const t = (text: string, values: object = {}) => () => new Templates({ Values: values }, [{ name: 'x', text }]).render('x');
    expect(t('{{ .Values.a.b }}')).toThrow('nil pointer evaluating interface {}.b');
    expect(t('{{ foo 1 }}')).toThrow('function "foo" not defined');
    expect(t('{{ if .Values.a }}')).toThrow('unexpected EOF');
    expect(t('{{- range $i, $x := .Values.l }}\n- {{ $x | quote }}{{ end }}', { l: ['a', 'b'] })()).toBe('\n- "a"\n- "b"');
    expect(t('{{ with .Values.o }}{{ toYaml . | nindent 2 }}{{ end }}', { o: { k: 1 } })()).toBe('\n  k: 1');
  });
});

describe('GitOps', () => {
  it('deshace lo hecho a mano y aplica lo que llega por Git', () => {
    const app = 'apiVersion: argoproj.io/v1alpha1\nkind: Application\nmetadata:\n  name: a\nspec:\n  source:\n    repoURL: https://git.example.com/a.git\n    path: .\n  destination:\n    namespace: default\n  syncPolicy:\n    automated:\n      selfHeal: true\n';
    const { state, sh } = lab({ git: { 'https://git.example.com/a.git': 'r' }, manifests: [app] }, { 'r/d.yaml': dep('web', 'nginx:1.27', 2) });
    sh('kubectl scale deploy web --replicas=5');
    sh('kubectl get deploy -w');
    expect(sh('kubectl get deploy web -o jsonpath={.spec.replicas}')).toBe('2');
    sim.setFile(state, 'r/d.yaml', dep('web', 'nginx:1.27', 4));
    expect(sh('git push')).toBe('Everything up-to-date');
    sh('git commit -am "cuatro"');
    sh('git push');
    sh('kubectl get deploy -w');
    expect(sh('kubectl get deploy web -o jsonpath={.spec.replicas}')).toBe('4');
  });
});

describe('OpenShift', () => {
  const ocp = (extra: object = {}) => ({ cluster: 'openshift', namespace: 't', ...extra });
  it('restricted-v2 da un UID del rango del proyecto y el grupo 0', () => {
    const { sh } = lab(ocp());
    sh('oc new-app --image=nginxinc/nginx-unprivileged:1.27 --name=web');
    sh('oc rollout status deployment/web');
    const start = /uid-range=(\d+)\//.exec(sh('oc describe project t'))![1];
    expect(sh('oc exec deploy/web -- id')).toBe(`uid=${start}(${start}) gid=0(root) groups=0(root),${start}`);
  });
  it('nginx normal falla por permisos, y quien no administra no puede dar anyuid', () => {
    const { sh } = lab(ocp({ manifests: [dep('web', 'nginx:1.27')] }));
    expect(sh('oc logs deploy/web')).toContain('(13: Permission denied)');
    expect(sh('oc adm policy add-scc-to-user anyuid -z default')).toContain('Forbidden');
  });
  it('con anyuid arranca como root', () => {
    const { sh } = lab(ocp({ user: 'kubeadmin', manifests: [dep('web', 'nginx:1.27')] }));
    sh('oc adm policy add-scc-to-user anyuid -z default');
    sh('oc delete pod -l app=web');
    sh('oc get pods');
    expect(sh('oc exec deploy/web -- id')).toContain('uid=0(root)');
    expect(sh('oc get pods -o yaml')).toContain('openshift.io/scc: anyuid');
  });
  it('una Route edge sin política no atiende HTTP; con Redirect, redirige', () => {
    const { sh } = lab(ocp({ commands: ['oc new-app --image=nginxinc/nginx-unprivileged:1.27 --name=web'] }));
    sh('oc create route edge a --service=web');
    sh('oc create route edge b --service=web --insecure-policy=Redirect');
    expect(sh('curl http://a-t.apps.lab.example.com')).toContain('Application is not available');
    expect(sh('curl -I http://b-t.apps.lab.example.com')).toContain('Location: https://b-t.apps.lab.example.com/');
    expect(sh('curl -k https://a-t.apps.lab.example.com')).toContain('Welcome to nginx');
  });
  it('un Dockerfile sin permisos para el grupo 0 construye, pero no arranca', () => {
    const file = (fix: string) => `FROM registry.access.redhat.com/ubi9/nodejs-20\nUSER 0\nCOPY . /app\nRUN mkdir /app/d\n${fix}USER 1001\nEXPOSE 8080\n`;
    const { state, sh } = lab(ocp(), { 'a/Dockerfile': file(''), 'a/s.js': "fs.writeFileSync('/app/d/x', '1')" });
    sh('oc new-build --binary --name=v');
    expect(sh('oc start-build v --from-dir=a --follow')).toContain('Push successful');
    sh('oc new-app v --name=v');
    sh('oc get pods');
    expect(sh('oc logs deploy/v')).toContain('EACCES: permission denied');
    sim.setFile(state, 'a/Dockerfile', file('RUN chgrp -R 0 /app/d && chmod -R g=u /app/d\n'));
    sh('oc start-build v --from-dir=a --follow');
    expect(sh('oc rollout status deployment/v')).toContain('successfully rolled out');
  });
  it('OLM: un canal que no existe se explica en la Subscription, y sin OperatorGroup no pasa nada', () => {
    const sub = (channel: string) => `apiVersion: operators.coreos.com/v1alpha1\nkind: Subscription\nmetadata:\n  name: s\nspec:\n  name: openshift-cert-manager-operator\n  channel: ${channel}\n  source: redhat-operators\n  sourceNamespace: openshift-marketplace\n`;
    const { sh } = lab(ocp({ user: 'kubeadmin' }), { 'mal.yaml': sub('nada'), 'bien.yaml': sub('stable-v1'), 'og.yaml': 'apiVersion: operators.coreos.com/v1\nkind: OperatorGroup\nmetadata:\n  name: og\nspec: {}\n' });
    sh('oc apply -f mal.yaml');
    sh('oc get pods');
    expect(sh('oc describe subscription s')).toContain('no operators found in channel nada of package openshift-cert-manager-operator');
    sh('oc apply -f bien.yaml');
    expect(sh('oc get csv -w')).not.toContain('Succeeded');
    expect(sh('oc get certificates')).toContain('the server doesn\'t have a resource type "certificates"');
    sh('oc apply -f og.yaml');
    expect(sh('oc get csv -w')).toContain('Succeeded');
    expect(sh('oc get certificates')).toContain('No resources found');
  });
  it('en un clúster Kubernetes no existen ni oc ni las Routes', () => {
    const { sh } = lab();
    expect(sh('oc whoami')).toBe('bash: oc: command not found');
    expect(sh('kubectl get routes')).toContain('the server doesn\'t have a resource type "routes"');
  });
});
