/** Estado del simulador Docker (docker-spec §4.2). Todo serializable salvo nada: se puede clonar. */
import type { Rng } from '@core/sim';
import type { ImageDef } from './data';

export interface Image {
  id: string;
  repoTags: string[];
  def: ImageDef;
  platform: string;
  /** Segundos del reloj lógico; negativo = antes de empezar el lab. */
  created: number;
  digest: string;
  dangling?: boolean;
}

export interface Port {
  host: number;
  hostIp: string;
  container: number;
  proto: 'tcp' | 'udp';
}

export interface Mount {
  type: 'volume' | 'bind' | 'tmpfs';
  /** Volumen: nombre. Bind: ruta relativa a ~/lab (`web`) o absoluta. Tmpfs: vacío. */
  source: string;
  target: string;
  ro: boolean;
}

export type ContainerStatus = 'created' | 'running' | 'exited' | 'restarting' | 'paused';

export interface Container {
  id: string;
  name: string;
  /** Ref tal como se pidió (`nginx:1.27`). */
  image: string;
  imageId: string;
  status: ContainerStatus;
  exitCode: number;
  oomKilled: boolean;
  ports: Port[];
  env: string[];
  mounts: Mount[];
  networks: string[];
  aliases: string[];
  ips: Record<string, string>;
  restart: string;
  user?: string;
  memory?: string;
  cpus?: string;
  readOnly: boolean;
  health?: { cmd: string; status: 'starting' | 'healthy' | 'unhealthy'; at: number };
  /** Capa escribible: ficheros creados o modificados dentro del contenedor. */
  fs: Record<string, string>;
  deleted: string[];
  logs: string[];
  cmd: string[];
  entrypoint: string[];
  workdir: string;
  autoRemove: boolean;
  created: number;
  started: number;
  finished: number;
  /** Número de comando a partir del cual acepta conexiones (Postgres, docker-spec §4.11). */
  readyAt: number;
  /** Tablas de Postgres cuando no hay volumen en `dataDir`. */
  pgTables: string[];
  compose?: { project: string; service: string; hash: string };
}

export interface Network {
  name: string;
  id: string;
  driver: 'bridge' | 'host' | 'null';
  /** Tercer octeto de 172.x.0.0/16; `undefined` en host/none. */
  subnet?: number;
  builtin: boolean;
  created: number;
  nextIp: number;
  compose?: string;
}

export interface Volume {
  name: string;
  data: Record<string, string>;
  tables: string[];
  created: number;
  compose?: string;
}

export interface Pushed {
  ref: string;
  platforms: string[];
  digest: string;
  def: ImageDef;
}

export interface Session {
  containerId: string;
  mode: 'run' | 'exec';
  user: string;
  cwd: string;
}

export interface DockerState {
  images: Image[];
  containers: Container[];
  networks: Network[];
  volumes: Volume[];
  files: Record<string, string>;
  history: string[];
  events: string[];
  logins: Record<string, string>;
  pushed: Pushed[];
  buildCache: Record<string, true>;
  builder: { name: string; active: boolean } | null;
  session: Session | null;
  clock: number;
  rng: Rng;
  hosts: string[];
  appWritesTo?: string;
  /** Comandos del usuario ejecutados hasta ahora (para esperas y health checks). */
  tick: number;
  /** `docker image prune` sin `-f` espera confirmación en la siguiente línea. */
  pendingConfirm?: { kind: 'image-prune' | 'container-prune' | 'system-prune'; all: boolean; volumes: boolean };
  /** Eventos de la línea en curso. */
  newEvents: string[];
}
