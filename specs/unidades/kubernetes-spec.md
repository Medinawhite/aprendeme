# Unidad Kubernetes y OpenShift · Especificación

> Segunda unidad de Aprendeme. Lee antes `specs/academia-spec.md`: aquí solo está lo propio de esta unidad.
> Contenido: `content/units/kubernetes/`. Plugin del simulador: `src/units/kubernetes/`.

**Versiones de referencia:** Kubernetes **1.36**, OpenShift **5.0** (basado en Kubernetes 1.36) y Helm **4**. Muchas empresas siguen en OpenShift 4.x: lo que se enseña debe valer también ahí, y si algo cambia entre 4.x y 5 se dice en la lección.

---

## 1. Alcance y objetivos por nivel

| Nivel | Kubernetes: al terminar, sabes… | OpenShift: al terminar, sabes… |
|---|---|---|
| `J` | Explicar las piezas del clúster; desplegar, exponer, configurar, escalar, actualizar y volver atrás una app con `kubectl` y YAML. | Qué añade a Kubernetes; trabajar con Projects y `oc`; desplegar con `oc new-app` y publicar con una Route. |
| `J/M` | Diagnosticar con método (`describe`, eventos, logs); usar probes, requests y limits; persistir datos; elegir el workload adecuado; publicar con Ingress y Gateway API. | Por qué una imagen falla por las SCC y cómo adaptarla; TLS en Routes; ImageStreams y builds. |
| `M` | Dar permisos mínimos con RBAC; endurecer Pods; aislar la red; escalar y repartir cargas; entregar con Kustomize, Helm, CI/CD y GitOps. | Operators y OLM; cómo se actualiza un clúster; Pipelines y GitOps. |

**Fuera del alcance:** instalar clústeres, administrar etcd a fondo, programar Operators y service mesh.

**Conocimientos previos:** ninguno obligatorio. La unidad es independiente de Docker: M1 repasa en una tarjeta qué es un contenedor y una imagen.

**Cifras:** 12 módulos · 52 lecciones · 11 troubleshooting · 61 labs (50 de lección y 11 de troubleshooting) · 457 pasos · 21 diagramas · 14 logros. Sin entrevistas (suspendidas, academia-spec §8).

## 2. Temario (IDs)

| Módulo | Lecciones | Troubleshooting |
|---|---|---|
| `kubernetes.m1` Fundamentos `J` | l1 Para qué sirve un orquestador · l2 Arquitectura del clúster · l3 kubectl, contextos y namespaces · l4 Manifiestos YAML y apply | — |
| `kubernetes.m2` Pods y Deployments `J` | l1 El Pod · l2 Labels y selectores · l3 Deployment, ReplicaSet y Pod · l4 Escalar, actualizar y volver atrás | t1 Rollout atascado en ImagePullBackOff |
| `kubernetes.m3` Services y configuración `J` | l1 Service ClusterIP · l2 NodePort y LoadBalancer · l3 DNS interno · l4 ConfigMaps · l5 Secrets | t1 Un Service sin endpoints |
| `kubernetes.m4` Salud y diagnóstico `J/M` | l1 Método de diagnóstico · l2 Estados de un Pod · l3 Probes · l4 Requests, limits y OOM | t1 CrashLoopBackOff |
| `kubernetes.m5` Datos y otros workloads `J/M` | l1 Volúmenes · l2 PV, PVC y StorageClass · l3 StatefulSet · l4 DaemonSet · l5 Job y CronJob | t1 Un PVC en Pending |
| `kubernetes.m6` Entrada de tráfico `J/M` | l1 Ingress · l2 TLS en Ingress · l3 Gateway API | t1 El dominio responde 503 |
| `kubernetes.m7` Seguridad `M` | l1 RBAC · l2 ServiceAccounts · l3 SecurityContext · l4 Pod Security · l5 NetworkPolicy | t1 Forbidden al llamar a la API |
| `kubernetes.m8` Escalado y scheduling `M` | l1 HPA · l2 Cómo elige nodo el scheduler · l3 Taints, tolerations y affinity · l4 PDB y drain | t1 Pods que no encuentran nodo |
| `kubernetes.m9` Entrega `M` | l1 Kustomize · l2 Charts de Helm · l3 helm upgrade y rollback · l4 Desplegar desde CI/CD · l5 GitOps | t1 Una release de Helm fallida |
| `kubernetes.m10` OpenShift esencial `J` | l1 Qué añade a Kubernetes · l2 Projects y oc · l3 oc new-app · l4 Routes | t1 Una Route que no llega a la app |
| `kubernetes.m11` Imágenes y SCC `J/M` | l1 SCC y UID arbitrario · l2 Adaptar una imagen · l3 TLS en Routes · l4 ImageStreams · l5 BuildConfig y S2I | t1 Una imagen que falla solo en OpenShift |
| `kubernetes.m12` OpenShift en producción `M` | l1 Operators y CRD · l2 Instalar con OLM · l3 Actualizaciones y MachineConfig · l4 Pipelines y GitOps | t1 Un Operator que no termina de instalarse |

El nivel sube dos veces: M1–M9 (Kubernetes) y M10–M12 (OpenShift). M10 se puede empezar sin M7–M9, pero sus lecciones dan por vistos M1–M4.

### 2.1 Qué se enseña antes de usarlo

Se aplica la regla «explica antes de preguntar» (academia-spec, principios). Dependencias que condicionan el orden:

- `kubectl describe` y los eventos se presentan en **m2.l1**, porque m2.t1 y m3.t1 los necesitan. m4.l1 los convierte en método.
- `kubectl rollout status/history/undo` se enseñan en **m2.l4**, antes de m2.t1.
- `kubectl get endpointslices` se enseña en **m3.l1**, antes de m3.t1. No se usa `kubectl get endpoints` salvo para reconocerlo.
- `kubectl logs --previous` se enseña en **m4.l1**, antes de m4.t1.
- `kubectl auth can-i --as` se enseña en **m7.l1**, antes de m7.t1.
- `oc adm policy` y la anotación `openshift.io/scc` se enseñan en **m11.l1**, antes de m11.t1.

### 2.2 Labs

Formato: objetivo del lab → comandos clave de la solución. Los manifiestos que edita el usuario van en `files`/`editable`.

| Paso | Lab | Comandos y recursos |
|---|---|---|
| m1.l1 | *(sin lab: concepto)* | — |
| m1.l2 | Reconoce las piezas: nodos y Pods del sistema | `kubectl get nodes -o wide`, `kubectl get pods -n kube-system` |
| m1.l3 | Crea el namespace `tienda` y déjalo por defecto | `kubectl create namespace`, `config get-contexts`, `config set-context --current --namespace=` |
| m1.l4 | Completa el manifiesto de un Pod y aplícalo dos veces | `apply -f`, `get -f`, `explain pod.spec` |
| m2.l1 | Lanza un Pod suelto, míralo por dentro y bórralo: no vuelve | `run`, `get pod -o wide`, `describe pod`, `logs`, `exec`, `delete pod` |
| m2.l2 | Selecciona Pods por label y cambia una | `get pods -l`, `--show-labels`, `label pod … --overwrite` |
| m2.l3 | Escribe un Deployment, borra un Pod y observa cómo se repone | `apply`, `get deploy,rs,pods`, `delete pod` |
| m2.l4 | Escala a 3, actualiza la imagen y vuelve atrás | `scale`, `set image`, `rollout status/history/undo` |
| m2.t1 | Tag inexistente en `web`: diagnostica y recupera el servicio | `get pods`, `describe pod`, `rollout undo` o `set image` |
| m3.l1 | Expón `api` dentro del clúster y mira sus endpoints | `expose deployment`, `get svc`, `get endpointslices`, `run … --rm -it -- curl` |
| m3.l2 | Publica `web` con NodePort | Service `type: NodePort`, `curl <ip-nodo>:<puerto>` |
| m3.l3 | Llama a un Service de otro namespace | `exec … -- nslookup`, `curl api.pagos` / `api.pagos.svc.cluster.local` |
| m3.l4 | Configura el color desde un ConfigMap, cámbialo y haz que los Pods lo cojan | `create configmap --from-literal`, `envFrom`, `patch configmap`, `rollout restart` |
| m3.l5 | Pasa la contraseña de la BD desde un Secret | `create secret generic`, `secretKeyRef`, `get secret -o jsonpath` + `base64 -d` |
| m3.t1 | `api` no responde: el selector no coincide | `get endpointslices`, `describe svc`, `get pods --show-labels` |
| m4.l1 | Encuentra la causa de tres Pods rotos distintos | `get pods`, `describe`, `get events --sort-by`, `logs --previous` |
| m4.l2 | Un Deployment parado en `Init:0/1`: su initContainer espera a un Service que no existe | `get pods`, `describe`, `logs -c`, `expose` |
| m4.l3 | Una app lenta que su liveness mata: añade readiness y startup | `readinessProbe`, `startupProbe`, `rollout status` |
| m4.l4 | Una app muere por OOM: ponle límites correctos | `describe pod` (`OOMKilled`), `set resources`, `top pod` |
| m4.t1 | `api` en CrashLoopBackOff: falta una variable | `logs --previous`, `describe`, `set env` |
| m5.l1 | Comparte ficheros entre dos contenedores con `emptyDir` | `volumes`, `volumeMounts`, `exec -c` |
| m5.l2 | Pide un disco y comprueba que los datos sobreviven | PVC, `get pvc,pv,sc`, `delete pod` |
| m5.l3 | Despliega una BD con identidad y disco propios | StatefulSet, `volumeClaimTemplates`, Service headless |
| m5.l4 | Un agente de logs en cada nodo | DaemonSet, `get ds`, `get pods -o wide` |
| m5.l5 | Lanza una tarea única y prográmala cada noche | `create job`, CronJob, `create job --from=cronjob/…` |
| m5.t1 | Un PVC en `Pending`: la StorageClass no existe | `describe pvc`, `get sc` |
| m6.l1 | Dos apps en un dominio, por ruta | Ingress con `ingressClassName`, `curl -H "Host: …"` |
| m6.l2 | Sirve el dominio por HTTPS | `create secret tls`, `spec.tls`, `curl -k https://…` |
| m6.l3 | Reparte tráfico 90/10 con Gateway API | Gateway, HTTPRoute con `weight`, `get httproute` |
| m6.t1 | El dominio devuelve 503 | `describe ingress`, `get endpointslices`, puerto del Service equivocado |
| m7.l1 | Da a `ana` solo lectura en `tienda` | Role, RoleBinding, `auth can-i --as` |
| m7.l2 | Una app que lista Pods con su propia identidad | `create serviceaccount`, `serviceAccountName`, `create token` |
| m7.l3 | Baja los privilegios de un contenedor | `runAsNonRoot`, `allowPrivilegeEscalation`, `capabilities`, `readOnlyRootFilesystem` |
| m7.l4 | Activa `restricted` en un namespace y corrige lo que rechaza | label `pod-security.kubernetes.io/enforce`, `apply` |
| m7.l5 | Solo `api` puede hablar con `db` | NetworkPolicy, `exec … -- nc -zv db 5432` |
| m7.t1 | Un job de CI recibe `Forbidden` | `auth can-i --list`, RoleBinding al ServiceAccount equivocado |
| m8.l1 | Escala `api` con la carga | `autoscale` / HPA `autoscaling/v2`, `get hpa -w`, `top pod` |
| m8.l2 | Lleva una app a un nodo con SSD | `label node`, `nodeSelector`, `describe node` |
| m8.l3 | Reserva un nodo y reparte réplicas | `taint nodes`, `tolerations`, `podAntiAffinity` |
| m8.l4 | Vacía un nodo sin cortar el servicio | PDB, `cordon`, `drain --ignore-daemonsets`, `uncordon` |
| m8.t1 | Pods en `Pending`: piden más CPU de la que hay y falta una toleration | `describe pod`, `describe node` |
| m9.l1 | Una base y dos entornos | `kustomization.yaml`, `kubectl kustomize`, `apply -k` |
| m9.l2 | Convierte un manifiesto en chart | `helm create`/plantillas, `helm template`, `helm install` |
| m9.l3 | Actualiza una release y vuelve atrás | `helm upgrade --set`, `helm history`, `helm rollback` |
| m9.l4 | Los pasos de un pipeline de despliegue | `diff -f`, `apply -f`, `rollout status --timeout` |
| m9.l5 | Un cambio a mano que GitOps deshace | `get application -n argocd`, `scale`, `describe application` |
| m9.t1 | `helm upgrade` falla y deja la release en `failed` | `helm status`, `helm history`, `helm rollback`, corregir `values.yaml` |
| m10.l1 | Mira qué trae de serie un clúster OpenShift | `oc get clusterversion`, `oc get clusteroperators`, `oc api-resources` |
| m10.l2 | Entra, crea un Project y cambia entre ellos | `oc login`, `oc new-project`, `oc project`, `oc whoami`, `oc status` |
| m10.l3 | Despliega una app desde una imagen | `oc new-app --image=… --name=`, `oc get all`, reconocer un DeploymentConfig |
| m10.l4 | Publica la app con una Route | `oc expose service`, `oc get route`, `curl` al host de la Route |
| m10.t1 | La Route devuelve «Application is not available» | `oc describe route`, `oc get endpointslices`, puerto/selector del Service |
| m11.l1 | Comprueba con qué UID y SCC corre tu Pod | `oc get pod -o jsonpath` (anotación `openshift.io/scc`), `oc exec -- id`, `oc get scc` |
| m11.l2 | Adapta un Dockerfile al UID arbitrario y despliega | Dockerfile (grupo 0, puerto > 1024), `oc new-build --binary`, `oc start-build --from-dir=.` |
| m11.l3 | Sirve la Route por HTTPS y redirige HTTP | `oc create route edge --insecure-policy=Redirect`, `curl -kI` |
| m11.l4 | Importa una imagen y despliega al cambiar el tag | `oc import-image --confirm`, `oc tag`, `oc set triggers deploy/… --from-image=` |
| m11.l5 | De código a imagen sin Dockerfile | `oc new-app nodejs~https://…`, `oc logs -f buildconfig/…`, `oc start-build` |
| m11.t1 | `nginx` falla con `Permission denied` solo en OpenShift | `oc logs`, `oc describe pod`, cambiar a una imagen *unprivileged* (no dar `anyuid`) |
| m12.l1 | Usa un recurso propio que gestiona un Operator | `oc get crd`, `oc explain`, `oc apply` de un CR, `oc get` del CR |
| m12.l2 | Instala un Operator desde el catálogo | `oc get packagemanifests`, Namespace, OperatorGroup y Subscription, `oc get csv` |
| m12.l3 | *(sin lab: concepto)* | `oc adm upgrade` y `oc get mcp` solo se leen en preguntas `predict` |
| m12.l4 | Lanza un pipeline y mira cómo despliega | `oc get pipelines`, `oc create -f pipelinerun.yaml`, `oc get taskruns` |
| m12.t1 | Una Subscription sin CSV | `oc describe subscription`, `oc get installplan`, canal inexistente o aprobación manual |

Reglas para escribirlos: nombres concretos en el `brief`, objetivos sobre **estado** antes que sobre comandos, y ejemplos de teoría con nombres distintos a los del lab.

## 3. Ficheros de la unidad

```
content/units/kubernetes/
  track.json                  niveles, mapHeader ("$ kubectl get modules -n aprendeme"), módulos, sandbox
  m1-fundamentos.json         m2-pods-deployments.json    m3-services-config.json
  m4-diagnostico.json         m5-datos-workloads.json     m6-entrada.json
  m7-seguridad.json           m8-escalado.json            m9-entrega.json
  m10-openshift.json          m11-imagenes-scc.json       m12-openshift-produccion.json
  achievements.json
  diagrams/*.svg
  sim/images.json             comportamiento de cada imagen
  sim/cluster.json            nodos, objetos de serie y entorno de cada tipo de clúster
  sim/resources.json          tipos: kind, plural, shortnames, apiVersion, namespaced, `explain`
  sim/operators.json          catálogo de Operators (OLM)
  sim/checks.json             checks propios y CLIs de la unidad
```

Entrada en `content/units.json`: `id: "kubernetes"`, `title: "Kubernetes y OpenShift"`, `color: "#A78BFA"` (se distingue del azul de Docker y del rojo de error), `simulator: "kubernetes"`, `status: "draft"` hasta cerrar la unidad.

---

## 4. Simulador (`src/units/kubernetes/`)

**Estado:** completo, M1–M12. La unidad sigue en `draft` hasta que se apruebe publicarla.

| Fichero | Contiene |
|---|---|
| `data.ts`, `state.ts` | Catálogos de `sim/*.json` · almacén de objetos, labels, cantidades y tiempo |
| `api.ts` | Lectura y validación de manifiestos, `create`, `apply` (mezcla a tres bandas) |
| `controllers.ts`, `kubelet.ts` | Deployment, ReplicaSet y scheduler · contenedores, probes y reinicios |
| `workloads.ts` | StatefulSet, DaemonSet, Job y CronJob |
| `storage.ts`, `volumes.ts` | PVC, PV y StorageClass · ficheros que ve cada contenedor y volumen que los guarda |
| `net.ts`, `entry.ts` | DNS, endpoints y peticiones · Ingress, Gateway API y Routes |
| `security.ts` | RBAC, Pod Security, SCC, identidad del proceso y NetworkPolicy |
| `scaling.ts` | HPA, affinity, reparto y PodDisruptionBudget |
| `gotemplate.ts`, `helm.ts`, `kustomize.ts`, `gitops.ts` | Plantillas, releases, overlays y Argo CD con un `git` mínimo |
| `openshift.ts`, `operators.ts` | Projects, ImageStreams y builds · OLM, el Operator de `Database` y Tekton |
| `viewkit.ts`, `views-m6.ts`, `view.ts` | Tablas de `get`, `describe` y salida YAML/JSON |
| `commands/` | `kubectl.ts`, `args.ts`, `auth.ts`, `nodes.ts`, `helm.ts`, `oc.ts`, `container.ts` (dentro de un Pod) y `shell.ts` (host) |
| `checks.ts` | Checks propios |

Implementa `UnitSimulator` (academia-spec §4.2). **Cada lab debe resolverse ejecutando su `solution`**; el golden test lo comprueba. No importa nada de `src/units/docker/`: lo común sale de `src/core/sim`.

### 4.1 Principios

- **Un almacén de objetos y controladores**, como el clúster real. Los comandos escriben objetos; los controladores los reconcilian. Así un mismo manifiesto da el mismo resultado con `apply`, `create`, Helm o GitOps.
- **Determinista:** sufijos de Pod, UID e IP salen de un PRNG con semilla por lab. El reloj lógico avanza 3–7 s por comando.
- **Tiempo en comandos:** un Pod creado en un comando sale `ContainerCreating` en ese mismo instante y pasa a su estado definitivo en el **comando siguiente** (arranca a los 3 s de tener nodo) (más `startupDelay` si su imagen lo tiene). `rollout status`, `wait`, `-w` y `helm --wait` adelantan el reloj hasta converger o agotar el `--timeout`.
- **Data-driven:** imágenes, nodos, tipos y Operators vienen de `sim/*.json`.
- **Fidelidad en lo que se enseña.** Lo real pero no soportado responde `(simulación) <comando> no está disponible en este lab`. Nunca se finge un éxito.
- **Ayuda:** `help` lista los comandos; `kubectl --help`, `oc --help` y `helm --help` muestran un resumen.

### 4.2 Estado

```ts
interface K8sState {
  kind: 'kubernetes' | 'openshift';       // setup.cluster
  objects: Map<string, K8sObject>;        // clave: `${plural}.${group}/${namespace}/${name}`
  files: Record<string, string>;          // ~/lab, sincronizado con el editor
  contexts: { name: string; cluster: string; user: string; namespace?: string }[];
  currentContext: string;
  user: string;                           // identidad activa (RBAC)
  releases: HelmRelease[];                // historial por release
  git: Record<string, K8sObject[]>;       // repos que observa GitOps
  registry: Record<string, ImageDef>;     // imágenes disponibles, incluidas las construidas
  session: { pod: string; container: string; namespace: string } | null;   // exec -it / run -it
  load: Record<string, number>;           // CPU simulada por Deployment (HPA, top)
  clock: number; rng: Rng; events: string[];
}
interface K8sObject { apiVersion: string; kind: string; metadata: Metadata; spec?: unknown; status?: unknown; data?: Record<string, string> }
```

Los Events de Kubernetes son objetos del almacén. `events` (en minúscula) son los del motor de checks, que no tienen nada que ver.

### 4.3 `setup` de los labs

| Clave | Ejemplo | Efecto |
|---|---|---|
| `cluster` | `"openshift"` | Tipo de clúster. Por defecto, `kubernetes`. Define nodos, objetos de serie y si existe `oc`. |
| `namespace` | `"tienda"` | Lo crea y lo deja como namespace del contexto. |
| `manifests` | `["…yaml…"]` | YAML (admite `---`) aplicado y reconciliado antes de empezar, como si llevara tiempo corriendo. |
| `nodes` | `[{"name": "worker-1", "cpu": "2", "memory": "4Gi", "labels": {}, "taints": []}]` | Sustituye los nodos por defecto. |
| `load` | `{"tienda/api": 180}` | Uso de CPU en % de su request. |
| `user` | `"kubeadmin"` | Identidad inicial. Por defecto, `admin` en Kubernetes y `ana` (sin permisos de clúster) en OpenShift. |
| `git` | `{"https://git.example.com/tienda.git": "repo"}` | Repositorio que observa una Application. El valor es la carpeta del lab que hace de copia de trabajo; los cambios llegan con `git commit` y `git push`. |
| `commands` | `["helm install web ./chart"]` | Comandos ya ejecutados al empezar, después de los manifiestos, con 90 s entre uno y otro. |

Nodos por defecto: `control-plane` (con taint `node-role.kubernetes.io/control-plane:NoSchedule`), `worker-1` y `worker-2` (4 CPU, 8 Gi), con `INTERNAL-IP` `10.0.0.10`, `10.0.0.11` y `10.0.0.12`. Los labs citan esas IP. `setup.manifests` se aplica en orden, con 90 s entre uno y otro y 240 s antes de empezar: dos versiones del mismo Deployment dejan dos revisiones, y la segunda queda a medias si no arranca (m2.t1).

### 4.4 Catálogo de imágenes (`sim/images.json`)

Por `ref`: `port`, `logs`, `http` (ruta → respuesta), `requiredEnv` (variable → líneas de error), `dependsOn` (variable con la URL de la que depende), `memoryMB` (consumo), `startupDelay`, `user` (UID por defecto), `writesTo` (rutas en las que escribe), `groupWritable`, `shell`, `tools`, `health` (ruta → código), `oneshot` (salida y código) y `builder` (imágenes S2I).

Imágenes que piden M1–M4: `nginx:1.27` y `1.28`, `httpd:2.4`, `busybox:1.36`, `postgres:16` (exige `POSTGRES_PASSWORD`), `curlimages/curl`, y en `ghcr.io/acme/`: `api:1.0` (puerto 3000), `api:2.0` (puerto 3000, exige `DATABASE_URL`), `herramientas:1.0` (`curl`, `nslookup`, `nc`; se queda en marcha), `colores:1.0` (variable `COLOR`), `catalogo:1.0` (puerto 3000, tarda 40 s, `/healthz` y `/ready`) e `informes:1.0` (consume 300 Mi, sin logs al morir).

Añadidos en M5: `redis:7`, `ghcr.io/acme/agente-logs:1.0` (se queda en marcha) y `ghcr.io/acme/copias:1.0` (`oneshot`: tarda 5 s y termina bien). `docRoot` marca la carpeta que publica un servidor web: si un volumen la tapa, se sirve lo que haya en él (403 si no hay `index.html`).

`sim/cluster.json` trae la StorageClass `standard` de kind (`rancher.io/local-path`, por defecto, `Delete`, `WaitForFirstConsumer`, sin ampliación, solo RWO y RWOP) y los ficheros de cada nodo para `hostPath`. Un PV de `local-path` ata a su nodo los Pods que lo usan.

Un contenedor con `while true; do …; sleep N; done` ejecuta el cuerpo cada N segundos, y `… && sleep infinity` lo ejecuta una vez y se queda esperando (m5.l1).

Un initContainer con `until nslookup <nombre>; do …; done` espera hasta que ese nombre resuelva y escribe el `echo` del bucle en sus logs (m4.l2).

Una `ref` ausente del catálogo produce `ErrImagePull` y después `ImagePullBackOff`, con el mensaje de *manifest unknown* en los eventos del Pod.

Desde M6: `writesTo`, `writeError` y `groupWritable` (en qué rutas escribe y si el grupo 0 puede), `needs` (lo que pide al API con su ServiceAccount) y `docRoot`. `sim/cluster.json` añade las IP de entrada (`entry`), los objetos de serie (`objects`: ClusterRoles, clases, SCC, ClusterOperators…) y el clúster `openshift`. `sim/openshift.json` tiene usuarios, repositorios para S2I y paquetes de OLM.

Las imágenes de ImageStreams y builds se guardan por digest, calculado sobre su propia definición. Un build de Dockerfile deduce usuario, puerto y permisos de las instrucciones, y de los `.js`, las rutas en las que escribe la app.

### 4.5 Controladores

Se ejecutan tras cada comando hasta que no hay cambios (máximo 50 vueltas; si se supera, es un error del simulador y el test falla).

| Controlador | Comportamiento |
|---|---|
| Deployment → ReplicaSet | Un RS por plantilla (hash estable). `RollingUpdate` respeta `maxSurge` y `maxUnavailable`: si los Pods nuevos no llegan a *Ready*, los viejos siguen. Historial de revisiones y `progressDeadlineSeconds`. |
| ReplicaSet / StatefulSet / DaemonSet | Reponen Pods. StatefulSet: en orden, nombres `db-0`, un PVC por réplica. DaemonSet: uno por nodo apto. |
| Job / CronJob | `completions`, `backoffLimit`. Un CronJob solo se dispara al adelantar el reloj o con `create job --from`. |
| Scheduler | Filtra nodos por recursos libres (requests), `nodeSelector`, taints, affinity y volúmenes. Si no cabe: `Pending` y evento `FailedScheduling` con el recuento por motivo. |
| Kubelet | Decide el estado del contenedor: imagen, configuración ausente (`CreateContainerConfigError`), initContainers, `requiredEnv`, memoria (`OOMKilled`, 137), `securityContext`, probes. Reinicios y `CrashLoopBackOff`. |
| EndpointSlice | Pods *Ready* que cumplen el selector, con su `targetPort`. |
| PV / PVC | `Bound` con provisión dinámica si la StorageClass existe; si no, `Pending` con evento. `WaitForFirstConsumer` espera a un Pod. |
| HPA | `ceil(réplicas × uso / objetivo)` con tolerancia del 10 %, y `min`/`max`. Reduce tras 5 minutos de reloj lógico. Sin requests de CPU muestra `<unknown>`. |
| Ingress / Gateway / Route | Resuelven host y ruta hasta un Service y sus endpoints. |
| OLM | Subscription → InstallPlan → CSV → CRD y Deployment del Operator. |
| GitOps | Compara el repositorio con el clúster: `Synced`/`OutOfSync`; con `selfHeal`, revierte. |
| Pipelines | Un PipelineRun ejecuta sus Tasks en orden y deja un TaskRun por cada una. |

**Admisión** (antes de guardar): esquema, RBAC, Pod Security y, en OpenShift, SCC.

### 4.6 Comandos soportados

**Shell** (prompt `dev@aprendeme:~/lab$ `): `help`, `clear`, `ls`, `cat`, `pwd`, `echo`, `history`, `base64 [-d]`, `grep [-i|-v]`, `curl [-s|-k|-I|-i|-H]`, y encadenado con `&&`, `|` y `$(…)`.

**kubectl** (en OpenShift, `oc` acepta lo mismo):

| Comando | Opciones soportadas |
|---|---|
| `get <tipo>[,<tipo>] [nombre]`, `get <tipo>/<nombre>`, `get -f` | `-n`, `-A`, `-l`, `-o wide\|yaml\|json\|name\|jsonpath=`, `--show-labels`, `--sort-by`, `-w` |
| `describe`, `explain`, `api-resources` | `-n`, `-l` |
| `apply`, `create`, `delete`, `diff` | `-f` (fichero, carpeta), `-k`, `-n`, `--dry-run=client -o yaml`, `--force --grace-period=0` |
| `create namespace\|deployment\|configmap\|secret generic\|secret tls\|job\|cronjob\|role\|rolebinding\|clusterrole\|clusterrolebinding\|serviceaccount\|token\|ingress` | Las propias: `--image`, `--replicas`, `--from-literal`, `--from-file`, `--cert`, `--key`, `--from`, `--schedule`, `--verb`, `--resource`, `--role`, `--user`, `--serviceaccount` |
| `run` | `--image`, `--port`, `--env`, `--labels`, `--restart=Never`, `--rm -it`, `-- comando` |
| `logs` | `-f`, `--previous`/`-p`, `-c`, `--tail`, `-l` |
| `exec [-it] … -- cmd` | `-c` |
| `expose`, `scale`, `autoscale`, `set image\|env\|resources`, `label`, `annotate`, `patch`, `taint` | Las habituales; `label` y `annotate` con `--overwrite` y `clave-` |
| `rollout status\|history\|undo\|restart` | `--timeout`, `--to-revision` |
| `wait` | `--for=condition=…`, `--timeout` |
| `port-forward` | Deja el reenvío activo para el `curl` siguiente (simplificación: no bloquea la terminal) |
| `top pod\|node` | `-n` |
| `cordon`, `uncordon`, `drain` | `--ignore-daemonsets`, `--delete-emptydir-data` |
| `auth can-i` | `--as`, `--list`, `-n` |
| `config get-contexts\|current-context\|use-context\|set-context` | `--current --namespace=` |
| `kustomize <dir>`, `cluster-info`, `version` | — |

`kubectl edit` no se soporta: la respuesta indica que uses el editor y `apply`.

**oc** (solo en clústeres OpenShift; en los demás, `bash: oc: command not found`): `login [-u|--token]`, `whoami [-t|--show-server]`, `new-project`, `project`, `projects`, `status`, `new-app` (`--image`, `--name`, `constructor~repo`), `expose service`, `create route edge|passthrough|reencrypt`, `get route|scc|is|bc|build|clusterversion|co|mcp|csv|subscription|installplan|packagemanifests`, `import-image --confirm`, `tag`, `new-build --binary`, `start-build [--from-dir|--follow]`, `logs bc/…`, `set triggers`, `adm policy add-scc-to-user|who-can`, `adm upgrade` y `adm top`.

**helm:** `create`, `lint`, `template`, `install`, `upgrade [--install]`, `list`, `status`, `history`, `rollback`, `uninstall`, `get values`, `show values`; con `-f`, `--set`, `-n`, `--create-namespace`, `--wait`, `--timeout`, `--rollback-on-failure` y `--dry-run`. `--atomic` funciona pero avisa de que está obsoleto: es el nombre de Helm 3.

Las plantillas admiten un subconjunto de Go templates: `.Values`, `.Release`, `.Chart`, `include`, `default`, `quote`, `toYaml`, `nindent`, `if/else`, `with` y `range`. Cualquier otra función da un error claro que la nombra.

**Dentro de un contenedor** (`exec -it`, `run -it`): `ls`, `cat`, `echo` con redirección, `env`, `id`, `whoami`, `hostname`, `curl`, `wget`, `nslookup`, `nc -zv`, `psql`, `sleep` y `exit`, según `shell` y `tools` de la imagen.

### 4.7 Red simulada

- **DNS:** `svc`, `svc.ns`, `svc.ns.svc` y `svc.ns.svc.cluster.local`; en un Service headless, `pod-0.svc`.
- **Desde el host:** NodePort en la IP de un nodo, LoadBalancer en su `EXTERNAL-IP`, dominios `*.example.com` hacia el Ingress o el Gateway, y `*.apps.lab.example.com` hacia el router de OpenShift.
- Sin endpoints, Ingress responde `503 Service Temporarily Unavailable` y una Route, la página «Application is not available».
- **NetworkPolicy:** en cuanto una política selecciona un Pod, solo entra lo permitido. Lo bloqueado acaba en *timeout*, no en *connection refused*; las lecciones enseñan esa diferencia.

### 4.8 Mensajes literales

El contenido los cita y un test los fija. Antes de implementar cada bloque se contrastan con la herramienta o la documentación de las versiones de referencia.

| Caso | Mensaje |
|---|---|
| Sin recursos | `No resources found in tienda namespace.` |
| No existe | `Error from server (NotFound): deployments.apps "web" not found` |
| Ya existe | `Error from server (AlreadyExists): namespaces "tienda" already exists` |
| Tipo desconocido | `error: the server doesn't have a resource type "pod1"` |
| Aplicar | `deployment.apps/web created` · `configured` · `unchanged` |
| `kind` inexistente | `no matches for kind "Deploymnt" in version "apps/v1"` |
| Campo inexistente | `strict decoding error: unknown field "spec.replica"` |
| Selector incoherente | `` `selector` does not match template `labels` `` |
| Sin permiso | `Error from server (Forbidden): pods is forbidden: User "ana" cannot list resource "pods" in API group "" in the namespace "tienda"` |
| Reinicios | `Back-off restarting failed container` |
| Sin nodo | `0/3 nodes are available: 2 Insufficient cpu, 1 node(s) had untolerated taint…` |
| Readiness | `Readiness probe failed: HTTP probe failed with statuscode: 503` |
| PVC esperando a su Pod | `waiting for first consumer to be created before binding` |
| StorageClass que no existe | `storageclass.storage.k8s.io "gp3" not found` |
| Cambiar un PVC | `spec: Forbidden: spec is immutable after creation except resources.requests and volumeAttributesClassName for bound claims` |
| Volumen sin declarar | `spec.containers[0].volumeMounts[0].name: Not found: "datos"` |
| `restartPolicy` en un Job | `Required value: valid values: "OnFailure", "Never"` |
| Límite menor que la request | `must be less than or equal to memory limit` |
| Label repetida | `error: 'entorno' already has a value (pruebas), and --overwrite is false` |
| Root prohibido | `container has runAsNonRoot and image will run as root` |
| Pod Security | `violates PodSecurity "restricted:latest": …` |
| PDB | `Cannot evict pod as it would violate the pod's disruption budget.` |
| Release repetida | `Error: INSTALLATION FAILED: cannot reuse a name that is still in use` |
| SCC | `unable to validate against any security context constraint` |

### 4.9 Eventos (check `event`)

| Evento | Cuándo |
|---|---|
| `curl:<origen>><destino>:<código\|refused\|timeout>` | `curl` desde el host (`host`) o desde un Pod |
| `dns:<pod>><nombre>:ok\|fail` | `nslookup` |
| `nc:<pod>><destino>:ok\|refused\|timeout` | `nc -zv` |
| `fs-read:<pod>:<ruta>:ok\|miss` · `fs-write:<pod>:<ruta>` | Lectura y escritura de ficheros |
| `persisted:<pvc>:<ruta>` | Un Pod lee de un PVC un fichero que escribió **otro** Pod |
| `apply:<tipo>/<nombre>:<created\|configured\|unchanged>` | `apply`, por cada objeto |
| `rollout:<deploy>:complete\|timeout` · `undo:<deploy>` | `rollout status` · `rollout undo` |
| `evicted:<pod>` · `drained:<nodo>` · `blocked:<pdb>` | `drain` |
| `helm:<acción>:<release>:<ok\|failed>` | `install`, `upgrade`, `rollback` |
| `can-i:<usuario>:<verbo>:<recurso>:yes\|no` | `auth can-i` |
| `build:<bc>:complete\|failed` · `pipelinerun:<nombre>:succeeded\|failed` | Builds y pipelines |
| `gitops:<app>:reverted\|synced` | GitOps deshace un cambio manual · aplica un commit |
| `git:push` · `login:<usuario>` | `git push` · `oc login` |
| `curl:…:cert` | HTTPS sin `-k` con un certificado de pruebas |

### 4.10 Checks propios (`sim/checks.json`)

| Check | Forma | Verdadero si… |
|---|---|---|
| `resource` | `{kind, name?, namespace?, exists?, match?}` | existe (o no) y cumple `match`: pares ruta → valor sobre el objeto, p. ej. `{"spec.replicas": 3}`. Admite `{"regex": …}`, `{"min": …}` y `{"max": …}`. |
| `workload` | `{name, kind?="Deployment", namespace?, ready?, image?, env?}` | tiene al menos `ready` réplicas listas **de la versión declarada**, con esa imagen y esas variables efectivas. Un rollout a medias no cuenta. |
| `pod` | `{name?, selector?, namespace?, image?, phase?, ready?, reason?, node?, uid?, scc?}` | algún Pod cumple todo. `name` admite prefijo (`web-*`). |
| `endpoints` | `{service, namespace?, min}` | el Service tiene al menos `min` endpoints listos. |
| `can` | `{as, verb, resource, namespace?, allowed}` | RBAC responde lo esperado. Se evalúa sobre el estado, no sobre lo tecleado. |
| `reachable` | `{from, to, port, allowed}` | la red (NetworkPolicy incluida) permite o bloquea la conexión. |
| `http` | `{host, path?, scheme?, port?, status}` | una petición desde fuera obtendría ese código. |
| `release` | `{name, namespace?, status?, revision?}` | estado de una release de Helm. |
| `context` | `{namespace?, user?}` | namespace o identidad activos. |

El mismo fichero declara en `"cli"` los comandos de la unidad y sus grupos: `{"kubectl": ["config", "rollout", …], "oc": […], "helm": […]}` (ver §8).

### 4.11 Tests obligatorios

1. **Golden test:** las 61 soluciones completan su lab, y ningún troubleshooting empieza con objetivos cumplidos.
2. **Unitarios:** rollout con Pods que no llegan a *Ready*, scheduler (cada motivo de rechazo), RBAC, NetworkPolicy, selectores y endpoints, HPA, plantillas de Helm, parches de Kustomize, SCC y Pod Security.
3. **Convergencia:** aplicar dos veces el mismo manifiesto da `unchanged` y no crea Pods nuevos.
4. **Mensajes literales** de §4.8 y cualquier otro que cite el contenido.

### 4.12 Simplificaciones

- El agente de GitOps mira el repositorio cada 20 s y deshace cambios a los 5 s (en Argo CD, minutos y segundos).
- El HPA usa una carga fija por app (`setup.load`) repartida entre sus Pods.
- El Ingress no redirige a HTTPS por su cuenta.
- `helm` solo instala charts de la carpeta del lab.
- En OpenShift, los Pods creados a mano pasan por la SCC de su ServiceAccount, también los de `kubeadmin`.
- `oc adm upgrade` solo informa.

Los Pods se borran al instante, sin pasar por `Terminating`; un PVC en uso sí espera. Borrarlo no bloquea la terminal: se avisa y se sigue. `rollout history` y `undo` solo funcionan con Deployments. En un Job fallido la columna DURATION sigue creciendo: es el comportamiento real.

Lo que el simulador **no** hace: guardar objetos en etcd, elegir líder, reintentos reales en el tiempo, métricas reales, certificados válidos (`curl` necesita `-k`), descargar charts de repositorios públicos ni clonar repositorios. S2I solo acepta los repositorios del catálogo.

---

## 5. Diagramas

Generados con `tools/diagrams/kubernetes_diagrams.py` (skill `crear-diagramas`), color de unidad `#A78BFA`.

| Fichero | Lección | Muestra |
|---|---|---|
| `cluster-architecture.svg` | m1.l2 | Plano de control (API server, etcd, scheduler, controller manager) y nodos (kubelet, runtime, kube-proxy). |
| `deployment-rs-pod.svg` | m2.l3 | Deployment → ReplicaSet → Pods, y quién repone qué. |
| `rolling-update.svg` | m2.l4 | Pods viejos y nuevos durante un rollout. |
| `service-clusterip.svg` | m3.l1 | Cliente → Service (IP estable) → endpoints por selector. |
| `pod-states.svg` | m4.l2 | Estados de un Pod y los motivos de espera más comunes. |
| `probes.svg` | m4.l3 | Startup → readiness (quita tráfico) y liveness (reinicia). |
| `pvc-flow.svg` | m5.l2 | Pod → PVC → StorageClass → PV. |
| `ingress.svg` | m6.l1 | Dominio → controlador de Ingress → Services por ruta. |
| `gateway-api.svg` | m6.l3 | GatewayClass, Gateway y HTTPRoute, y quién gestiona cada uno. |
| `rbac.svg` | m7.l1 | Sujeto ← RoleBinding → Role → recursos y verbos. |
| `network-policy.svg` | m7.l5 | Tráfico permitido y bloqueado hacia `db`. |
| `hpa-loop.svg` | m8.l1 | Métricas → cálculo → réplicas. |
| `taints-affinity.svg` | m8.l3 | El taint repele, la toleration permite, la affinity atrae. |
| `helm-render.svg` | m9.l2 | Plantillas + values → manifiestos → release. |
| `gitops-loop.svg` | m9.l5 | Git ← compara → agente → clúster. |
| `openshift-layers.svg` | m10.l1 | Kubernetes y lo que OpenShift añade encima. |
| `route-flow.svg` | m10.l4 | DNS comodín → router → Service → Pods. |
| `scc-uid.svg` | m11.l1 | SCC → UID del rango del Project y grupo 0. |
| `route-tls.svg` | m11.l3 | Dónde se descifra en edge, passthrough y reencrypt. |
| `s2i-build.svg` | m11.l5 | Código + imagen constructora → build → ImageStream → despliegue. |
| `operator-loop.svg` | m12.l1 | CR → Operator → recursos que gestiona. |

## 6. Logros de la unidad

En `achievements.json`, solo con reglas de academia-spec §9.2:

| ID | Título | Regla |
|---|---|---|
| `kubernetes.first-deployment` | Primer despliegue | `lesson-completed` m2.l3 |
| `kubernetes.connected` | Todo conectado | `module-completed` m3 |
| `kubernetes.diagnostician` | Forense de Pods | `module-completed` m4 |
| `kubernetes.storage-keeper` | Datos a salvo | `module-completed` m5 |
| `kubernetes.gatekeeper` | Portero del clúster | `module-completed` m6 |
| `kubernetes.least-privilege` | Mínimo privilegio | `module-completed` m7 |
| `kubernetes.capacity-planner` | Todo en su nodo | `module-completed` m8 |
| `kubernetes.delivery` | Entrega continua | `module-completed` m9 |
| `kubernetes.openshift` | Bienvenido a OpenShift | `module-completed` m10 |
| `kubernetes.arbitrary-uid` | UID cualquiera | `module-completed` m11 |
| `kubernetes.operator` | Operador de guardia | `module-completed` m12 |
| `kubernetes.troubleshooter` | Doctor Kube | `troubleshooting-count` 3 |
| `kubernetes.on-call` | Busca del clúster | `troubleshooting-count` 11 |
| `kubernetes.helmsman` | Timonel | `unit-completed` |

## 7. Entrevistas

Suspendidas (academia-spec §8). No se escriben ni se cargan.

## 8. Cambios genéricos que necesita la academia

Ninguno lleva lógica de Kubernetes al núcleo:

1. **`tools/validate_content.py`:** el aviso de «comando sin explicar» solo reconoce `docker …`. Debe leer las CLIs de cada unidad de `sim/checks.json` (`"cli"`), y añadir esa clave a Docker.
2. **`src/core/ui/icons.ts`:** iconos nuevos para la unidad y sus logros (`ship-wheel`, `gauge`, `key`, `git-branch`).

## 9. Datos verificados

Comprobado el 14 de diciembre de 2026. La documentación de Red Hat no deja leerse entera de forma automática: lo marcado con * sale de los extractos del buscador.

| Dato | Resultado |
|---|---|
| SCC por defecto en OpenShift 5.0 | `restricted-v2` para todo usuario autenticado. Existe además `restricted-v3`, que exige *user namespaces*.* |
| OLM en OpenShift 5.0 | OLM v1 (`ClusterExtension`) es GA. La documentación de 5.0 lo describe junto al clásico, y la consola aún no enseña lo instalado con v1.* No se ha encontrado una frase que diga hasta cuándo sigue el clásico: si una versión lo retira, revisar m12.l2 y m12.t1. |
| BuildConfig y S2I | Siguen existiendo. Red Hat orienta lo nuevo a Builds for OpenShift (Shipwright) y Pipelines.* |
| DeploymentConfig | Obsoleto desde 4.14. |
| Gateway API en OpenShift | GA desde 4.19, con el controlador `openshift.io/gateway-controller/v1`.* |

Los formatos de tabla y los mensajes principales están contrastados con el código fuente de Kubernetes 1.36.0, Helm 4.0.0 y `oc` (rama `main`).

Ya confirmado: OpenShift 5.0 se basa en Kubernetes 1.36 (blog de Red Hat); DeploymentConfig está obsoleto desde 4.14 (Red Hat); Helm 3 deja de recibir parches el 10 de febrero de 2027 y Helm 4 documenta `--rollback-on-failure` (helm.sh); que `--atomic` siga funcionando con aviso solo lo dicen blogs; Kubernetes anunció la retirada de ingress-nginx, con mantenimiento hasta marzo de 2026, y recomienda Gateway API (kubernetes.io).
