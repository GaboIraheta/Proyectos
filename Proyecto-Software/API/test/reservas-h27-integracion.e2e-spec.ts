import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '@Prisma/services';
import type { EstadoReserva } from '@PrismaClient';
import { crearApp } from './helpers/crear-app.js';

const ejecutar = promisify(execFile);

/**
 * Pruebas de integración de H27 (BE-27.3) con los usuarios del seed:
 * reservas recibidas (BE-27.1) y detalle compartido (BE-27.2).
 *
 * Carga el seed (`npm run db:seed`, idempotente) y entra por la API con
 * `arrendador`, `arrendador2` y `demo`. No supone que la base esté vacía: el
 * seed ya tiene reservas del arrendador, así que las aserciones se apoyan en
 * los datos propios de esta suite, que se identifican por sus ids:
 * - un bien propio del arrendador, con un título único;
 * - 25 reservas de `demo` sobre ese bien, 5 de cada estado filtrable, en
 *   fechas lejanas y distintas (ninguna choca con `reserva_sin_solape`);
 * - dos reservas EN_COLA con la misma fecha de inicio, para el desempate por
 *   fecha de creación;
 * - un arrendatario temporal: el seed solo tiene uno (`demo`).
 *
 * Al terminar borra solo lo que creó: sus reservas, su bien, el arrendatario
 * temporal y las sesiones (refresh tokens) que abrió con los usuarios del
 * seed. Nunca borra datos del seed ni de otras suites.
 */
describe('H27 con los usuarios del seed: reservas recibidas y detalle compartido (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;

  const PASSWORD_SEED = 'Demo1234!';
  const sufijo = Date.now().toString(36);
  const ESTADOS: EstadoReserva[] = [
    'EN_COLA',
    'CONFIRMADA',
    'RECHAZADA',
    'EN_CURSO',
    'FINALIZADA',
  ];

  const otroInquilino = {
    nombreUsuario: `h27_inq_${sufijo}`,
    email: `h27_inq_${sufijo}@example.com`,
    password: 'Str0ngPass',
    rol: 'ARRENDATARIO',
  };

  type Usuario = 'arrendador' | 'arrendador2' | 'demo' | 'otroInquilino';
  const ids = {} as Record<Usuario, string>;
  const tokens = {} as Record<Usuario, string>;
  /** Refresh tokens que abrió esta suite con los usuarios del seed. */
  const sesionesSeed: string[] = [];

  const tituloBien = `H27 integración ${sufijo}`;
  let bienId = '';
  /** Reservas de esta suite, en el orden en que deben listarse. */
  const propias: string[] = [];
  const estadoDe = new Map<string, EstadoReserva>();
  /** Reserva CONFIRMADA de esta suite para probar el detalle. */
  let reservaDetalle = '';

  const http = () => request(app!.getHttpServer());

  const entrar = async (email: string, password: string) => {
    const res = await http()
      .post('/api/v1/auth/login')
      .send({ email, password })
      .expect(200);
    return {
      token: res.body.accessToken as string,
      refreshToken: res.body.refreshToken as string,
      id: res.body.user.id as string,
    };
  };

  const recibidas = (token: string | undefined, query = '') => {
    const peticion = http().get(`/api/v1/reservas/recibidas${query}`);
    return token ? peticion.set('Authorization', `Bearer ${token}`) : peticion;
  };

  const detalle = (id: string, token: string) =>
    http()
      .get(`/api/v1/reservas/${id}`)
      .set('Authorization', `Bearer ${token}`);

  interface Elemento {
    id: string;
    estado: EstadoReserva;
    fechaInicio: string;
    creadaEn: string;
    bien: { id: string };
    arrendador: { id: string };
  }

  /**
   * Recorre todas las páginas y comprueba de paso la paginación: misma
   * `pagina` que la pedida, el mismo `total` en todas, 20 elementos en cada
   * página con `hayMas`, y tantos elementos en total como dice `total`.
   */
  const todasLasPaginas = async (token: string, filtro = '') => {
    const items: Elemento[] = [];
    let pagina = 1;
    let total = -1;
    for (;;) {
      const res = await recibidas(token, `?pagina=${pagina}${filtro}`).expect(
        200,
      );
      expect(res.body.pagina).toBe(pagina);
      if (total === -1) total = res.body.total as number;
      expect(res.body.total).toBe(total);
      items.push(...(res.body.items as Elemento[]));
      if (!res.body.hayMas) {
        expect(res.body.items.length).toBeLessThanOrEqual(20);
        break;
      }
      expect(res.body.items).toHaveLength(20);
      pagina += 1;
    }
    expect(items).toHaveLength(total);
    return { items, total, ultimaPagina: pagina };
  };

  const dia = (n: number) =>
    new Date(Date.UTC(2095, 0, 1) + n * 24 * 60 * 60 * 1000);

  const crearReserva = async (
    inicio: Date,
    estado: EstadoReserva,
    creadaEn: Date,
  ) =>
    (
      await prisma!.reserva.create({
        data: {
          bienId,
          arrendatarioId: ids.demo,
          fechaInicio: inicio,
          fechaFin: inicio,
          estado,
          creadaEn,
        },
      })
    ).id;

  beforeAll(async () => {
    await ejecutar('npm', ['run', 'db:seed'], { env: process.env });

    app = await crearApp();
    const db = app.get(PrismaService);
    prisma = db;

    for (const [clave, email] of [
      ['arrendador', 'arrendador@example.com'],
      ['arrendador2', 'arrendador2@example.com'],
      ['demo', 'demo@example.com'],
    ] as const) {
      const sesion = await entrar(email, PASSWORD_SEED);
      sesionesSeed.push(sesion.refreshToken);
      tokens[clave] = sesion.token;
      ids[clave] = sesion.id;
    }

    await http().post('/api/v1/users').send(otroInquilino).expect(201);
    const sesion = await entrar(otroInquilino.email, otroInquilino.password);
    tokens.otroInquilino = sesion.token;
    ids.otroInquilino = sesion.id;

    bienId = (
      await db.bien.create({
        data: {
          arrendadorId: ids.arrendador,
          tipo: 'PROPIEDAD',
          categoria: 'Casa',
          titulo: tituloBien,
          descripcion: 'Bien de prueba de integración de H27',
          precio: 60,
          unidadCobro: 'NOCHE',
          departamento: 'San Salvador',
          municipio: 'San Salvador',
        },
      })
    ).id;

    const creada = new Date('2026-11-01T12:00:00.000Z');
    for (let i = 0; i < 25; i += 1) {
      const estado = ESTADOS[i % ESTADOS.length]!;
      const id = await crearReserva(dia(2 * i), estado, creada);
      propias.push(id);
      estadoDe.set(id, estado);
    }
    // Misma fecha de inicio: primero la creada más recientemente.
    const vieja = await crearReserva(
      dia(100),
      'EN_COLA',
      new Date('2026-11-01T12:00:00.000Z'),
    );
    const nueva = await crearReserva(
      dia(100),
      'EN_COLA',
      new Date('2026-11-02T12:00:00.000Z'),
    );
    propias.push(nueva, vieja);
    estadoDe.set(nueva, 'EN_COLA');
    estadoDe.set(vieja, 'EN_COLA');

    reservaDetalle = propias.find((id) => estadoDe.get(id) === 'CONFIRMADA')!;
  }, 120_000);

  afterAll(async () => {
    try {
      if (prisma) {
        // Solo lo que creó esta suite. Las reservas no tienen pagos ni
        // depósitos, así que se pueden borrar directamente.
        if (bienId) {
          await prisma.reserva.deleteMany({ where: { bienId } });
          await prisma.bien.deleteMany({ where: { id: bienId } });
        }
        if (sesionesSeed.length > 0) {
          const hashes = sesionesSeed.map((token) =>
            createHash('sha256').update(token).digest('hex'),
          );
          await prisma.refreshToken.deleteMany({
            where: { tokenHash: { in: hashes } },
          });
        }
        const delTemporal = { email: otroInquilino.email };
        await prisma.solicitudVerificacion.deleteMany({
          where: { usuario: delTemporal },
        });
        await prisma.notificacion.deleteMany({
          where: { destinatario: delTemporal },
        });
        await prisma.usuario.deleteMany({ where: delTemporal });
      }
    } finally {
      await app?.close();
    }
  });

  describe('GET /api/v1/reservas/recibidas', () => {
    it('el arrendador recibe sus reservas de varios estados, ordenadas y en páginas de 20', async () => {
      const { items, total, ultimaPagina } = await todasLasPaginas(
        tokens.arrendador,
      );

      // Hay más de una página: el seed y esta suite suman más de 20.
      expect(total).toBeGreaterThan(20);
      expect(ultimaPagina).toBeGreaterThan(1);
      expect(new Set(items.map((item) => item.id)).size).toBe(total);

      // Todas son de bienes del arrendador.
      for (const item of items) {
        expect(item.arrendador.id).toBe(ids.arrendador);
      }

      // Orden: fechaInicio ascendente, creadaEn descendente y, al final, id.
      for (let i = 1; i < items.length; i += 1) {
        const [a, b] = [items[i - 1]!, items[i]!];
        const enOrden =
          a.fechaInicio < b.fechaInicio ||
          (a.fechaInicio === b.fechaInicio &&
            (a.creadaEn > b.creadaEn ||
              (a.creadaEn === b.creadaEn && a.id < b.id)));
        expect(enOrden).toBe(true);
      }

      // Las de esta suite aparecen todas, en el orden esperado y con sus
      // cinco estados.
      const deEstaSuite = items.filter((item) => estadoDe.has(item.id));
      expect(deEstaSuite.map((item) => item.id)).toEqual(propias);
      for (const item of deEstaSuite) {
        expect(item.estado).toBe(estadoDe.get(item.id));
        expect(item.bien.id).toBe(bienId);
      }
      expect(new Set(deEstaSuite.map((item) => item.estado))).toEqual(
        new Set(ESTADOS),
      );

      // Después de la última página no hay más elementos.
      const despues = await recibidas(
        tokens.arrendador,
        `?pagina=${ultimaPagina + 1}`,
      ).expect(200);
      expect(despues.body).toEqual({
        items: [],
        pagina: ultimaPagina + 1,
        total,
        hayMas: false,
      });
    });

    it.each(ESTADOS)(
      'con estado=%s devuelve solo reservas de ese estado, entre ellas las de esta suite',
      async (estado) => {
        const { items } = await todasLasPaginas(
          tokens.arrendador,
          `&estado=${estado}`,
        );

        for (const item of items) {
          expect(item.estado).toBe(estado);
          expect(item.arrendador.id).toBe(ids.arrendador);
        }
        const esperadas = propias.filter((id) => estadoDe.get(id) === estado);
        expect(
          items.map((item) => item.id).filter((id) => estadoDe.has(id)),
        ).toEqual(esperadas);
      },
    );

    it('arrendador2 no ve ninguna reserva de los bienes de arrendador', async () => {
      const { items } = await todasLasPaginas(tokens.arrendador2);

      for (const item of items) {
        expect(item.arrendador.id).toBe(ids.arrendador2);
        expect(item.bien.id).not.toBe(bienId);
        expect(estadoDe.has(item.id)).toBe(false);
      }
      expect(JSON.stringify(items)).not.toContain(tituloBien);
    });

    it('un arrendatario (demo) recibe 403, sin elementos', async () => {
      const res = await recibidas(tokens.demo).expect(403);

      expect(res.body).not.toHaveProperty('items');
      expect(JSON.stringify(res.body)).not.toContain(bienId);
    });

    it('sin sesión responde 401', async () => {
      const res = await recibidas(undefined).expect(401);

      expect(res.body).not.toHaveProperty('items');
    });

    it.each(['CANCELADA', 'INVALIDO', 'en_cola'])(
      'un estado inválido (%s) responde 400',
      async (estado) => {
        const res = await recibidas(
          tokens.arrendador,
          `?estado=${estado}`,
        ).expect(400);

        expect(res.body).not.toHaveProperty('items');
      },
    );
  });

  describe('GET /api/v1/reservas/{id}', () => {
    it('el arrendatario dueño (demo) recibe 200 con su reserva', async () => {
      const res = await detalle(reservaDetalle, tokens.demo).expect(200);

      expect(res.body).toMatchObject({
        id: reservaDetalle,
        estado: 'CONFIRMADA',
        bien: { id: bienId, titulo: tituloBien },
        arrendatario: { id: ids.demo, nombreUsuario: 'demo' },
        arrendador: { id: ids.arrendador, nombreUsuario: 'arrendador' },
      });
    });

    it('el arrendador dueño del bien recibe 200 con la misma reserva', async () => {
      const delDemo = await detalle(reservaDetalle, tokens.demo).expect(200);
      const delArrendador = await detalle(
        reservaDetalle,
        tokens.arrendador,
      ).expect(200);

      expect(delArrendador.body).toEqual(delDemo.body);
    });

    it.each(['arrendador2', 'otroInquilino'] as const)(
      '%s recibe 404 sin datos de la reserva',
      async (usuario) => {
        const res = await detalle(reservaDetalle, tokens[usuario]).expect(404);

        expect(res.body.message).toBe('La reserva no existe.');
        for (const campo of ['id', 'bien', 'arrendatario', 'arrendador']) {
          expect(res.body).not.toHaveProperty(campo);
        }
        const cuerpo = JSON.stringify(res.body);
        expect(cuerpo).not.toContain(reservaDetalle);
        expect(cuerpo).not.toContain(tituloBien);
        expect(cuerpo).not.toContain(ids.demo);
      },
    );
  });
});
