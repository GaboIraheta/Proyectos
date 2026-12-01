import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import request from 'supertest';
import { PrismaClient } from '@PrismaClient';
import { esZonaUtc } from '@Verificaciones/repositories';

/**
 * El cron real de la revisión simulada (BE-18.1): un documento se resuelve en
 * 30 segundos como máximo, sin simular el paso del tiempo.
 *
 * Las demás pruebas corren con NODE_ENV=test, que apaga el procesador sin
 * excepción. Para no debilitar esa protección, esta prueba levanta la API
 * compilada (`dist/main.js`) en un proceso aparte con una configuración
 * explícita: NODE_ENV=development, REVISION_VERIFICACION_ACTIVA=true, la cola
 * de reservas apagada, un puerto libre y la misma base de pruebas, que debe
 * estar en UTC. Los documentos se suben por HTTP, sin tocar `creada_en`.
 * Necesita `npm run build` antes de correrla.
 */
describe('Revisión simulada con el cron real (e2e)', () => {
  const raiz = process.cwd();
  const main = path.join(raiz, 'dist', 'main.js');
  const workerCompilado = path.join(
    raiz,
    'dist',
    'verificaciones',
    'workers',
    'revision-simulada.worker.js',
  );

  let api: ChildProcess | undefined;
  let salida = '';
  let base = '';
  let carpetaUploads = '';
  let prisma: PrismaClient;
  const usuarios: string[] = [];

  const sufijo = Date.now().toString(36);
  const MAXIMO_MS = 30_000;

  const puertoLibre = () =>
    new Promise<number>((resolve, reject) => {
      const servidor = createServer();
      servidor.unref();
      servidor.on('error', reject);
      servidor.listen(0, '127.0.0.1', () => {
        const direccion = servidor.address();
        const puerto = typeof direccion === 'object' ? direccion!.port : 0;
        servidor.close(() => resolve(puerto));
      });
    });

  const esperar = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  /** Espera a que la API del proceso hijo responda, o falla con su salida. */
  const esperarArranque = async () => {
    const limite = Date.now() + 25_000;
    while (Date.now() < limite) {
      if (api?.exitCode !== null) {
        throw new Error(`La API terminó antes de arrancar:\n${salida}`);
      }
      try {
        const res = await request(base).get('/api/v1');
        if (res.status === 200) return;
      } catch {
        // Todavía no escucha.
      }
      await esperar(250);
    }
    throw new Error(`La API no arrancó a tiempo:\n${salida}`);
  };

  const registrarEIniciarSesion = async (prefijo: string, rol: string) => {
    const usuario = {
      nombreUsuario: `${prefijo}_${sufijo}`,
      email: `${prefijo}_${sufijo}@example.com`,
      password: 'Str0ngPass',
      rol,
    };
    await request(base).post('/api/v1/users').send(usuario).expect(201);
    const login = await request(base)
      .post('/api/v1/auth/login')
      .send({ email: usuario.email, password: usuario.password })
      .expect(200);
    usuarios.push(login.body.user.id as string);
    return login.body.accessToken as string;
  };

  const cargar = (token: string, nombre: string) =>
    request(base)
      .post('/api/v1/verificaciones')
      .set('Authorization', `Bearer ${token}`)
      .attach(
        'documento',
        Buffer.concat([
          Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
          Buffer.alloc(64),
        ]),
        { filename: nombre },
      )
      .expect(201);

  /** Consulta mi-estado hasta que deje de estar EN_REVISION o pase el límite. */
  const esperarResultado = async (token: string, desde: number) => {
    for (;;) {
      const res = await request(base)
        .get('/api/v1/verificaciones/mi-estado')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      if (res.body.estado !== 'EN_REVISION') {
        return {
          cuerpo: res.body as Record<string, unknown>,
          ms: Date.now() - desde,
        };
      }
      if (Date.now() - desde > MAXIMO_MS) {
        throw new Error(`Sin resultado tras ${MAXIMO_MS} ms:\n${salida}`);
      }
      await esperar(500);
    }
  };

  beforeAll(async () => {
    if (!existsSync(main) || !existsSync(workerCompilado)) {
      throw new Error(
        'Falta la API compilada con la revisión simulada: ejecuta `npm run build` antes de esta prueba.',
      );
    }
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
    });
    const [{ zona }] = await prisma.$queryRaw<
      { zona: string }[]
    >`SELECT current_setting('TimeZone') AS zona`;
    if (!esZonaUtc(zona)) {
      throw new Error(
        `La base de pruebas está en "${zona}": la revisión simulada requiere PostgreSQL en UTC.`,
      );
    }
    carpetaUploads = await mkdtemp(path.join(tmpdir(), 'revision-cron-e2e-'));
    const puerto = await puertoLibre();
    base = `http://127.0.0.1:${puerto}`;

    api = spawn(process.execPath, [main], {
      cwd: raiz,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        PORT: String(puerto),
        REVISION_VERIFICACION_ACTIVA: 'true',
        COLA_RESERVAS_ACTIVA: 'false',
        PAGO_SIMULADO_DEMORA_MS: '0',
        UPLOADS_DIR: carpetaUploads,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    api.stdout?.on('data', (d: Buffer) => (salida += d.toString()));
    api.stderr?.on('data', (d: Buffer) => (salida += d.toString()));

    await esperarArranque();
  });

  afterAll(async () => {
    try {
      if (api && api.exitCode === null) {
        const fin = new Promise((resolve) => api!.once('exit', resolve));
        api.kill();
        await fin;
      }
      if (prisma && usuarios.length > 0) {
        await prisma.notificacion.deleteMany({
          where: { destinatarioId: { in: usuarios } },
        });
        await prisma.solicitudVerificacion.deleteMany({
          where: { usuarioId: { in: usuarios } },
        });
        await prisma.usuario.deleteMany({ where: { id: { in: usuarios } } });
      }
    } finally {
      await prisma?.$disconnect();
      if (carpetaUploads) {
        await rm(carpetaUploads, { recursive: true, force: true });
      }
    }
  });

  it(
    'cedula.jpg y rechazar_1.png se resuelven en menos de 30 segundos, con su aviso',
    async () => {
      const tokenA = await registrarEIniciarSesion(
        'verif_cron_ten',
        'ARRENDATARIO',
      );
      const tokenB = await registrarEIniciarSesion(
        'verif_cron_arr',
        'ARRENDADOR',
      );

      const desde = Date.now();
      const aprobada = await cargar(tokenA, 'cedula.jpg');
      const rechazada = await cargar(tokenB, 'rechazar_1.png');

      const [resultadoA, resultadoB] = await Promise.all([
        esperarResultado(tokenA, desde),
        esperarResultado(tokenB, desde),
      ]);

      expect(resultadoA.ms).toBeLessThanOrEqual(MAXIMO_MS);
      expect(resultadoB.ms).toBeLessThanOrEqual(MAXIMO_MS);
      // La espera mínima de 10 segundos también se cumple con el reloj real.
      expect(resultadoA.ms).toBeGreaterThanOrEqual(10_000);
      expect(resultadoA.cuerpo).toMatchObject({
        estado: 'VERIFICADO',
        solicitudId: aprobada.body.id,
        motivo: null,
      });
      expect(resultadoB.cuerpo).toMatchObject({
        estado: 'RECHAZADO',
        solicitudId: rechazada.body.id,
        motivo: 'Documento no válido (revisión simulada).',
      });

      const avisos = await prisma.notificacion.findMany({
        where: {
          tipoReferencia: 'SOLICITUD_VERIFICACION',
          referenciaId: {
            in: [aprobada.body.id as string, rechazada.body.id as string],
          },
        },
      });
      expect(avisos).toHaveLength(2);
    },
    MAXIMO_MS + 15_000,
  );
});
