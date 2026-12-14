/** PVC, PV y StorageClass (kubernetes-spec §4.5): provisión dinámica, espera al primer Pod y borrado. */
import { addObj, clone, find, list, quantity, record, removeObj, type EventRec, type Json, type K8sState, type Obj } from './state';

const DEFAULT_CLASS = 'storageclass.kubernetes.io/is-default-class';
const CONTROLLER = 'persistentvolume-controller';
export const isDefaultClass = (sc: Obj): boolean => sc.metadata.annotations?.[DEFAULT_CLASS] === 'true';

export function createClasses(s: K8sState): void {
  for (const { name, default: def, ...fields } of s.cluster.storageClasses)
    addObj(s, { apiVersion: 'storage.k8s.io/v1', kind: 'StorageClass', metadata: { name, ...(def ? { annotations: { [DEFAULT_CLASS]: 'true' } } : {}) }, ...fields });
}

/** Un PVC sin clase recibe la clase por defecto al crearse. */
export function defaultClaim(s: K8sState, claim: Obj): void {
  const sc = list(s, 'StorageClass').find(isDefaultClass);
  if (claim.spec.storageClassName === undefined && sc) claim.spec.storageClassName = sc.metadata.name;
  claim.spec.volumeMode ??= 'Filesystem';
}

export const claimNames = (pod: Obj): string[] => ((pod.spec.volumes ?? []) as Json[]).map((v) => v.persistentVolumeClaim?.claimName).filter(Boolean);
/** Pods que impiden borrar un PVC. Uno sin nodo no cuenta: aún no ha montado nada. */
export const usersOf = (s: K8sState, claim: Obj): Obj[] => list(s, 'Pod', claim.metadata.namespace).filter((p) => p.spec.nodeName && claimNames(p).includes(claim.metadata.name));
const classOf = (s: K8sState, claim: Obj): Obj | undefined => find(s, 'StorageClass', undefined, claim.spec.storageClassName ?? '');
export const volumeOf = (s: K8sState, claim: Obj): Obj | undefined => find(s, 'PersistentVolume', undefined, claim.spec.volumeName ?? '');
const claimOf = (s: K8sState, pv: Obj): Obj | undefined => s.objs.find((o) => o.metadata.uid === pv.spec.claimRef?.uid);

export const volumePhase = (s: K8sState, pv: Obj): string => (!pv.spec.claimRef ? 'Available' : claimOf(s, pv) ? 'Bound' : 'Released');

/** Repite un evento como mucho cada 15 segundos, como hace el controlador. */
function repeat(s: K8sState, o: Obj, type: EventRec['type'], reason: string, message: string, from = CONTROLLER): void {
  const prev = s.clusterEvents.find((e) => e.uid === o.metadata.uid && e.message === message);
  if (!prev || s.clock - prev.last >= 15) record(s, o, type, reason, message, from);
}

function bind(claim: Obj, pv: Obj): void {
  claim.spec.volumeName = pv.metadata.name;
  pv.spec.claimRef = { apiVersion: 'v1', kind: 'PersistentVolumeClaim', name: claim.metadata.name, namespace: claim.metadata.namespace, uid: claim.metadata.uid };
}

/** Crea el PV de un PVC. El de `local-path` vive en un nodo y ata a él los Pods que lo usen. */
function provision(s: K8sState, claim: Obj, sc: Obj, node?: string): boolean {
  const def = s.cluster.provisioners[sc.provisioner];
  if (!def) {
    repeat(s, claim, 'Normal', 'ExternalProvisioning', `Waiting for a volume to be created either by the external provisioner '${sc.provisioner}' or manually by the system administrator. If volume creation is delayed, please verify that the provisioner is running and correctly registered.`);
    return false;
  }
  repeat(s, claim, 'Normal', 'Provisioning', `External provisioner is provisioning volume for claim "${claim.metadata.namespace}/${claim.metadata.name}"`, sc.provisioner);
  if ((claim.spec.accessModes as string[]).some((m) => !def.accessModes.includes(m))) {
    repeat(s, claim, 'Warning', 'ProvisioningFailed', `failed to provision volume with StorageClass "${sc.metadata.name}": ${def.error}`, sc.provisioner);
    return false;
  }
  const pv = addObj(s, {
    apiVersion: 'v1', kind: 'PersistentVolume', metadata: { name: `pvc-${claim.metadata.uid}`, annotations: { 'pv.kubernetes.io/provisioned-by': sc.provisioner } },
    spec: {
      accessModes: clone(claim.spec.accessModes), capacity: { storage: claim.spec.resources.requests.storage }, persistentVolumeReclaimPolicy: sc.reclaimPolicy ?? 'Delete', storageClassName: sc.metadata.name, volumeMode: 'Filesystem',
      ...(node ? { nodeAffinity: { required: { nodeSelectorTerms: [{ matchExpressions: [{ key: 'kubernetes.io/hostname', operator: 'In', values: [node] }] }] } } } : {}),
    },
  });
  bind(claim, pv);
  record(s, claim, 'Normal', 'ProvisioningSucceeded', `Successfully provisioned volume ${pv.metadata.name}`, sc.provisioner);
  return true;
}

function fits(s: K8sState, pv: Obj, claim: Obj): boolean {
  return (
    volumePhase(s, pv) === 'Available' && (pv.spec.storageClassName ?? '') === (claim.spec.storageClassName ?? '') && quantity(pv.spec.capacity?.storage)! >= quantity(claim.spec.resources.requests.storage)! &&
    (claim.spec.accessModes as string[]).every((m) => ((pv.spec.accessModes ?? []) as string[]).includes(m)) && (!claim.spec.volumeName || claim.spec.volumeName === pv.metadata.name)
  );
}

export function claims(s: K8sState): boolean {
  let changed = false;
  for (const claim of list(s, 'PersistentVolumeClaim')) {
    if (claim.metadata.deleting) {
      if (!usersOf(s, claim).length) {
        removeObj(s, claim);
        changed = true;
      }
      continue;
    }
    if (volumeOf(s, claim)) continue;
    const free = list(s, 'PersistentVolume').find((pv) => fits(s, pv, claim));
    if (free) {
      bind(claim, free);
      changed = true;
      continue;
    }
    const name = claim.spec.storageClassName ?? '';
    const sc = classOf(s, claim);
    if (!name) repeat(s, claim, 'Normal', 'FailedBinding', 'no persistent volumes available for this claim and no storage class is set');
    else if (!sc) repeat(s, claim, 'Warning', 'ProvisioningFailed', `storageclass.storage.k8s.io "${name}" not found`);
    else if (sc.volumeBindingMode === 'WaitForFirstConsumer') repeat(s, claim, 'Normal', 'WaitForFirstConsumer', 'waiting for first consumer to be created before binding');
    else changed = provision(s, claim, sc) || changed;
  }
  for (const pv of list(s, 'PersistentVolume'))
    if (volumePhase(s, pv) === 'Released' && pv.spec.persistentVolumeReclaimPolicy === 'Delete') {
      removeObj(s, pv);
      changed = true;
    }
  return changed;
}

/** Nodo al que está atado un PV, si lo está. */
export const nodeOfVolume = (pv: Obj): string | undefined => pv.spec.nodeAffinity?.required?.nodeSelectorTerms?.[0]?.matchExpressions?.find((e: Json) => e.key === 'kubernetes.io/hostname')?.values?.[0];

/** Motivo por el que los volúmenes de un Pod impiden elegir nodo, o los nodos a los que le atan. */
export function volumesForScheduling(s: K8sState, pod: Obj): { error?: string; nodes: string[]; pending: Obj[] } {
  const nodes: string[] = [];
  const pending: Obj[] = [];
  for (const name of claimNames(pod)) {
    const claim = find(s, 'PersistentVolumeClaim', pod.metadata.namespace, name);
    if (!claim) return { error: `persistentvolumeclaim "${name}" not found`, nodes, pending };
    if (claim.metadata.deleting) return { error: `persistentvolumeclaim "${name}" is being deleted`, nodes, pending };
    const pv = volumeOf(s, claim);
    const node = pv && nodeOfVolume(pv);
    if (node) nodes.push(node);
    if (pv) continue;
    if (classOf(s, claim)?.volumeBindingMode !== 'WaitForFirstConsumer') return { error: 'pod has unbound immediate PersistentVolumeClaims', nodes, pending };
    pending.push(claim);
  }
  return { nodes, pending };
}

/** Crea en el nodo elegido los discos que esperaban a su primer Pod. */
export const provisionPending = (s: K8sState, pending: Obj[], node: string): boolean => pending.every((c) => provision(s, c, classOf(s, c)!, node));
