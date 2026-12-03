/** Tests unitarios del simulador Docker (docker-spec §4.14.2 y §4.14.3). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dockerSimulator as sim } from '../index';
import { parseDockerfile } from '../commands/build';
import { parseFlags, f, v } from '../commands/flags';
import type { DockerState } from '../state';

function lab(setup: unknown = null, files: Record<string, string> = {}) {
  const state = sim.createState(setup, files) as DockerState;
  const run = (line: string) => {
    const r = sim.run(state, line);
    return { text: r.lines.map((l) => l.text).join('\n'), events: r.events ?? [], lines: r.lines };
  };
  return { state, run };
}

const NODE_APP = {
  'package.json': '{"name":"api","scripts":{"start":"node server.js"}}\n',
  'server.js': "require('express')\n",
  Dockerfile: 'FROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\n',
};

describe('flags de docker run', () => {
  const specs = [f('detach', 'd'), f('interactive', 'i'), f('tty', 't'), v('name'), v('publish', 'p'), v('env', 'e')];
  it('combina cortos, usa = y para en la imagen', () => {
    const p = parseFlags(['-dit', '--name=web', '-p8080:80', '-e', 'A=1', 'nginx', 'sh', '-c', 'echo -d'], specs, 'run', { stopAfter: 1 });
    expect(p.error).toBeUndefined();
    expect([...p.flags.keys()]).toEqual(['detach', 'interactive', 'tty', 'name', 'publish', 'env']);
    expect(p.flags.get('publish')).toEqual(['8080:80']);
    expect(p.positionals).toEqual(['nginx', 'sh', '-c', 'echo -d']);
  });
  it('rechaza flags desconocidos con el mensaje de Docker', () => {
    expect(parseFlags(['--foo', 'x'], specs, 'run').error).toBe("unknown flag: --foo\nSee 'docker run --help'.");
  });
});

describe('ciclo de vida y puertos', () => {
  it('nombre en uso y puerto ocupado', () => {
    const { run } = lab({ images: ['nginx:1.27'] });
    run('docker run -d --name web -p 8080:80 nginx:1.27');
    expect(run('docker run -d --name web nginx:1.27').text).toContain('The container name "/web" is already in use');
    expect(run('docker run -d --name web2 -p 8080:80 nginx:1.27').text).toContain('Bind for 0.0.0.0:8080 failed: port is already allocated');
  });

  it('curl al puerto publicado emite eventos y al no publicado falla', () => {
    const { run } = lab({ images: ['nginx:1.27'] });
    run('docker run -d --name web -p 8080:80 nginx:1.27');
    expect(run('curl localhost:8080').events).toEqual(['curl:8080:ok', 'curl:8080:ok:<!DOCTYPE html>']);
    expect(run('curl localhost:9090').events).toEqual(['curl:9090:fail']);
  });

  it('formato de docker ps', () => {
    const { run } = lab({ images: ['nginx:1.27'] });
    run('docker run -d --name web -p 8080:80 nginx:1.27');
    const [header, row] = run('docker ps').text.split('\n');
    expect(header).toMatch(/^CONTAINER ID {3}IMAGE {8}COMMAND {19}CREATED {9}STATUS {9}PORTS {18}NAMES$/);
    expect(row).toMatch(/^[0-9a-f]{12} {3}nginx:1\.27 {3}"\/docker-entrypoint\.s…" {3}\d+ seconds ago {3}Up \d+ seconds {3}0\.0\.0\.0:8080->80\/tcp {3}web$/);
  });

  it('formato de docker images con dangling', () => {
    const { run } = lab({ images: ['nginx:1.27', '<none>'] });
    const lines = run('docker images').text.split('\n');
    expect(lines[0]).toMatch(/^REPOSITORY {3}TAG {6}IMAGE ID {7}CREATED {7}SIZE$/);
    expect(lines.some((l) => /^<none> {7}<none> {3}[0-9a-f]{12}/.test(l))).toBe(true);
  });

  it('es determinista', () => {
    const a = lab({ images: ['nginx:1.27'] });
    const b = lab({ images: ['nginx:1.27'] });
    expect(a.run('docker run -d nginx:1.27').text).toBe(b.run('docker run -d nginx:1.27').text);
  });
});

describe('Dockerfile y caché', () => {
  it('parser: continuaciones, comentarios e instrucciones desconocidas', () => {
    const ins = parseDockerfile('# comentario\nfrom alpine\nRUN apk add \\\n    curl\n');
    expect(ins.map((i) => i.text)).toEqual(['FROM alpine', 'RUN apk add curl']);
    expect(() => parseDockerfile('FROM alpine\nFRUM x\n')).toThrow('dockerfile parse error on line 2: unknown instruction: FRUM');
  });

  it('la caché se invalida al cambiar un fichero copiado', () => {
    const { run, state } = lab(null, NODE_APP);
    run('docker build -t api:1 .');
    expect(run('docker build -t api:1 .').events).toContain('cache-hit:RUN npm ci --omit=dev');
    state.files['server.js'] = "console.log('v2')\n";
    const events = run('docker build -t api:1 .').events;
    expect(events).toContain('cache-hit:RUN npm ci --omit=dev');
    expect(events).not.toContain('cache-hit:COPY . .');
    state.files['package.json'] = '{"name":"api","version":"2"}\n';
    expect(run('docker build -t api:1 .').events).not.toContain('cache-hit:RUN npm ci --omit=dev');
  });

  it('COPY de un fichero que no existe falla como BuildKit', () => {
    const { run } = lab(null, { Dockerfile: 'FROM alpine\nCOPY app.js /app/\n' });
    expect(run('docker build -t x .').text).toMatch(/failed to calculate checksum of ref .*"\/app\.js": not found/);
  });

  it('el tamaño refleja .dockerignore y la imagen base', () => {
    const { run, state } = lab(null, { ...NODE_APP, 'node_modules/express/package.json': '{}' });
    run('docker build -t pesada .');
    state.files['.dockerignore'] = 'node_modules\n';
    run('docker build -t ligera .');
    const sizes = Object.fromEntries(state.images.map((i) => [i.repoTags[0], i.def.sizeMB]));
    expect(sizes['pesada:latest']! - sizes['ligera:latest']!).toBeGreaterThan(150);
  });

  it('avisos de BuildKit: forma shell y secretos en ARG', () => {
    const { run } = lab(null, { Dockerfile: 'FROM alpine\nARG NPM_TOKEN\nCMD echo hola\n' });
    const text = run('docker build -t x .').text;
    expect(text).toContain('JSONArgsRecommended');
    expect(text).toContain('SecretsUsedInArgOrEnv');
  });
});

describe('redes y DNS', () => {
  it('en la bridge por defecto no hay DNS por nombre; en una red de usuario sí', () => {
    const { run } = lab({ images: ['redis:7', 'nginx:1.27'] });
    run('docker run -d --name cache redis:7');
    run('docker run -d --name web nginx:1.27');
    expect(run('docker exec web ping -c 1 cache').text).toContain("ping: bad address 'cache'");
    run('docker network create app-net');
    run('docker network connect app-net cache');
    run('docker network connect app-net web');
    expect(run('docker exec web ping -c 1 cache').events).toContain('ping:web>cache:ok');
  });

  it('la API falla con ENOTFOUND si la base de datos no está en su red', () => {
    const { run } = lab({ images: ['acme/api:2.0', 'postgres:16'], networks: ['app-net'], containers: [{ name: 'db', image: 'postgres:16', network: 'app-net', env: ['POSTGRES_PASSWORD=x'] }] });
    run('docker run -d --name api -e DATABASE_URL=postgres://db:5432/x acme/api:2.0');
    expect(run('docker logs api').text).toBe('Error: getaddrinfo ENOTFOUND db');
  });
});

describe('permisos', () => {
  it('un usuario no root no puede escuchar en un puerto < 1024', () => {
    const { run } = lab(null, { ...NODE_APP, Dockerfile: NODE_APP.Dockerfile.replace('EXPOSE 3000', 'ENV PORT=80\nEXPOSE 80') });
    run('docker build -t api .');
    run('docker run -d --name api --user 1000 api');
    expect(run('docker logs api').text).toBe('Error: listen EACCES: permission denied 0.0.0.0:80');
  });

  it('OpenShift: UID arbitrario necesita grupo 0 con permisos de escritura', () => {
    const base = NODE_APP.Dockerfile.replace('EXPOSE 3000', 'ENV PORT=8080\nEXPOSE 8080');
    const a = lab({ appWritesTo: '/app/cache' }, { ...NODE_APP, Dockerfile: base });
    a.run('docker build -t api .');
    a.run('docker run -d --name api --user 1000650000:0 api');
    expect(a.run('docker logs api').text).toBe("Error: EACCES: permission denied, mkdir '/app/cache'");
    const b = lab({ appWritesTo: '/app/cache' }, { ...NODE_APP, Dockerfile: base.replace('COPY . .', 'COPY . .\nRUN chgrp -R 0 /app && chmod -R g=u /app') });
    b.run('docker build -t api .');
    b.run('docker run -d --name api --user 1000650000:0 api');
    expect(b.state.containers[0]!.status).toBe('running');
  });

  it('el volumen de solo lectura no deja escribir', () => {
    const { run } = lab({ images: ['alpine:latest'] });
    expect(run('docker run --rm -v datos:/data:ro alpine sh -c "echo x > /data/a"').text).toContain('Read-only file system');
  });
});

describe('Compose', () => {
  const COMPOSE = (dep: string, health = '') =>
    `services:\n  api:\n    image: acme/api:2.0\n    environment:\n      DATABASE_URL: postgres://postgres:x@db:5432/postgres\n    depends_on:\n${dep}\n  db:\n    image: postgres:\${PG_TAG:-16}\n    environment:\n      POSTGRES_PASSWORD: x\n${health}`;
  const HEALTH = '    healthcheck:\n      test: ["CMD-SHELL", "pg_isready -U postgres"]\n';

  it('ordena por depends_on, espera a healthy e interpola con valores por defecto', () => {
    const { run, state } = lab({ images: ['acme/api:2.0', 'postgres:16'] }, { 'compose.yaml': COMPOSE('      db:\n        condition: service_healthy', HEALTH) });
    const text = run('docker compose up -d').text;
    expect(text.indexOf('lab-db-1')).toBeLessThan(text.indexOf('lab-api-1'));
    expect(text).toMatch(/Container lab-db-1 +Healthy/);
    expect(state.containers.find((c) => c.name === 'lab-api-1')!.status).toBe('running');
  });

  it('sin healthcheck la API arranca antes que Postgres y falla; un segundo up la arregla', () => {
    const { run, state } = lab({ images: ['acme/api:2.0', 'postgres:16'] }, { 'compose.yaml': COMPOSE('      - db') });
    run('docker compose up -d');
    expect(state.containers.find((c) => c.name === 'lab-api-1')!.status).toBe('exited');
    expect(run('docker compose logs api').text).toMatch(/ECONNREFUSED/);
    run('docker compose up -d');
    expect(state.containers.find((c) => c.name === 'lab-api-1')!.status).toBe('running');
  });

  it('service_healthy sin healthcheck y errores de esquema y YAML', () => {
    expect(lab({ images: ['acme/api:2.0', 'postgres:16'] }, { 'compose.yaml': COMPOSE('      db:\n        condition: service_healthy') }).run('docker compose up -d').text).toContain(
      'dependency failed to start: container lab-db-1 has no healthcheck configured',
    );
    expect(lab(null, { 'compose.yaml': 'services:\n  web:\n    imagen: nginx\n' }).run('docker compose up -d').text).toBe('validating compose.yaml: services.web additional property imagen not allowed');
    expect(lab(null, { 'compose.yaml': 'services:\n  web:\n    image: nginx:1.27\n   ports:\n' }).run('docker compose up -d').text).toMatch(/^yaml: line 4: /);
  });
});

describe('mensajes literales que cita el contenido (no regresión)', () => {
  const content = readFileSync(join(import.meta.dirname, '../../../../content/units/docker/m2-imagenes.json'), 'utf8');

  it('rmi con un contenedor parado que usa la imagen', () => {
    const { run } = lab({ images: ['hello-world:latest'], containers: [{ name: 'saludo', image: 'hello-world:latest', status: 'exited' }] });
    const text = run('docker rmi hello-world').text;
    expect(text).toMatch(/^Error response from daemon: conflict: unable to remove repository reference "hello-world" \(must force\) - container [0-9a-f]{12} is using its referenced image/);
    expect(content).toContain('conflict: unable to remove repository reference');
  });

  it('pull access denied, executable file not found, not running, unauthorized', () => {
    const { run } = lab({ images: ['gcr.io/distroless/static-debian12:nonroot', 'api:local', 'ghcr.io/acme/api:1.0=api:local'] });
    expect(run('docker pull noexiste/imagen:1').text).toContain('pull access denied for noexiste/imagen');
    expect(run('docker push ghcr.io/acme/api:1.0').text).toContain('unauthorized: unauthenticated: User cannot be authenticated with the token provided.');
    run('docker run -d --name app api:local');
    run('docker stop app');
    expect(run('docker exec app ls').text).toMatch(/container [0-9a-f]{64} is not running/);
    const b = lab(null, { Dockerfile: 'FROM gcr.io/distroless/static-debian12:nonroot\nCOPY a /a\nENTRYPOINT ["/a"]\n', a: 'x' });
    b.run('docker build -t d .');
    b.run('docker run -d --name d d');
    expect(b.run('docker exec -it d sh').text).toContain('executable file not found in $PATH');
  });
});
