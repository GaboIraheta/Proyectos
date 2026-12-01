import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configurarApp } from '../src/app.setup.js';
import { PrismaService } from '@Prisma/services';
import {
  EstadoNotificacion,
  ModuloOrigen,
  Rol,
} from '@PrismaClient';

describe('GET /api/v1/notificaciones (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  const sufijo = randomUUID().replaceAll('-', '').slice(0, 12);
  const password = 'Str0ngPass';

  const usuarioA = {
    nombreUsuario: `nt21a_${sufijo}`,
    email: `nt21a_${sufijo}@example.com`,
    password,
    rol: Rol.ARRENDADOR,
  };

  const usuarioB = {
    nombreUsuario: `nt21b_${sufijo}`,
    email: `nt21b_${sufijo}@example.com`,
    password,
    rol: Rol.ARRENDATARIO,
  };

  let usuarioAId = '';
  let usuarioBId = '';
  let tokenA = '';
  let tokenB = '';
  
  const registrarYEntrar = async (
    datos: {
        nombreUsuario: string;
        email: string;
        password: string;
        rol: Rol
    },
  ): Promise<{ id: string; token: string }> => {
    const registro = await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(datos)
      .expect(201);

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        email: datos.email,
        password: datos.password,
      })
      .expect(200);

    return {
      id: registro.body.id as string,
      token: login.body.accessToken as string,
    };
  };

  const consultar = (token: string, pagina?: string) => {
    const url =
      pagina === undefined
        ? '/api/v1/notificaciones'
        : `/api/v1/notificaciones?pagina=${encodeURIComponent(pagina)}`;

    return request(app.getHttpServer())
      .get(url)
      .set('Authorization', `Bearer ${token}`);
  };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = modulo.createNestApplication<NestExpressApplication>();    
    configurarApp(app);
    await app.init();

    prisma = app.get(PrismaService);

    const a = await registrarYEntrar(usuarioA);
    usuarioAId = a.id;
    tokenA = a.token;

    const b = await registrarYEntrar(usuarioB);
    usuarioBId = b.id;
    tokenB = b.token;
  });

  afterAll(async () => {
    if (prisma) {
      const ids = [usuarioAId, usuarioBId].filter(Boolean);

      if (ids.length > 0) {
        await prisma.notificacion.deleteMany({
          where: {
            destinatarioId: { in: ids },
          },
        });

        await prisma.refreshToken.deleteMany({
          where: {
            userId: { in: ids },
          },
        });

        await prisma.usuario.deleteMany({
          where: {
            id: { in: ids },
          },
        });
      }
    }

    if (app) await app.close();
  });

  it('devuelve 401 cuando no existe sesión', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/notificaciones')
      .expect(401);
  });

  it.each([
    '0',
    '-1',
    'abc',
    '1.5',
    '1e2',
    '999999999999999999999999',
  ])('devuelve 400 con pagina=%s', async (pagina) => {
    await consultar(tokenA, pagina).expect(400);
  });

  it('devuelve lista vacía para un usuario sin avisos', async () => {
    const respuesta = await consultar(tokenA).expect(200);

    expect(respuesta.body).toEqual({
      noLeidas: 0,
      total: 0,
      pagina: 1,
      tamanoPagina: 20,
      notificaciones: [],
    });
  });

  it('pagina, ordena y aísla los avisos de dos usuarios', async () => {
    const base = new Date('2026-11-01T12:00:00.000Z');

    await prisma.notificacion.createMany({
      data: [
        ...Array.from({ length: 25 }, (_, i) => ({
          destinatarioId: usuarioAId,
          titulo: `Aviso ${i + 1}`,
          mensaje: 'Mensaje de prueba',
          moduloOrigen: ModuloOrigen.RESERVAS,
          estado:
            [0, 12, 24].includes(i)
              ? EstadoNotificacion.NO_LEIDA
              : EstadoNotificacion.LEIDA,
          creadaEn: new Date(base.getTime() + i * 60_000),
        })),
        {
          destinatarioId: usuarioBId,
          titulo: 'Aviso privado',
          mensaje: 'Solo para el usuario B',
          moduloOrigen: ModuloOrigen.PAGOS,
          estado: EstadoNotificacion.NO_LEIDA,
          creadaEn: new Date('2026-11-15T12:00:00.000Z'),
        },
      ],
    });

    const primera = await consultar(tokenA, '1').expect(200);
    const segunda = await consultar(tokenA, '2').expect(200);
    const tercera = await consultar(tokenA, '3').expect(200);
    const ajena = await consultar(tokenB, '1').expect(200);

    expect(primera.body.noLeidas).toBe(3);
    expect(primera.body.total).toBe(25);
    expect(primera.body.pagina).toBe(1);
    expect(primera.body.tamanoPagina).toBe(20);
    expect(primera.body.notificaciones).toHaveLength(20);

    expect(segunda.body.noLeidas).toBe(3);
    expect(segunda.body.total).toBe(25);
    expect(segunda.body.notificaciones).toHaveLength(5);

    expect(tercera.body.notificaciones).toEqual([]);
    expect(tercera.body.total).toBe(25);

    expect(ajena.body.total).toBe(1);
    expect(ajena.body.noLeidas).toBe(1);
    expect(ajena.body.notificaciones[0].titulo)
      .toBe('Aviso privado');

    const todos = [
      ...primera.body.notificaciones,
      ...segunda.body.notificaciones,
    ] as Array<{
      id: string;
      titulo: string;
      creadaEn: string;
    }>;

    expect(
      todos.some((aviso) => aviso.titulo === 'Aviso privado'),
    ).toBe(false);

    const fechas = todos.map(
      (aviso) => new Date(aviso.creadaEn).getTime(),
    );

    expect(fechas).toEqual(
      [...fechas].sort((a, b) => b - a),
    );

    expect(new Set(todos.map((aviso) => aviso.id)).size)
      .toBe(25);

    expect(Object.keys(todos[0]).sort()).toEqual([
      'creadaEn',
      'estado',
      'id',
      'mensaje',
      'moduloOrigen',
      'titulo',
    ]);
  });

  it('responde en menos de 2 segundos con 500 avisos', async () => {
    await prisma.notificacion.deleteMany({
      where: { destinatarioId: usuarioAId },
    });

    await prisma.notificacion.createMany({
      data: Array.from({ length: 500 }, (_, i) => ({
        destinatarioId: usuarioAId,
        titulo: `Aviso de rendimiento ${i + 1}`,
        mensaje: 'Prueba de rendimiento HTTP',
        moduloOrigen: ModuloOrigen.RESERVAS,
        estado:
          i % 2 === 0
            ? EstadoNotificacion.NO_LEIDA
            : EstadoNotificacion.LEIDA,
      })),
    });

    // Calentamiento previo de la ruta.
    await consultar(tokenA, '1').expect(200);

    const inicio = performance.now();

    const respuesta = await consultar(tokenA, '1').expect(200);

    const duracion = performance.now() - inicio;

    expect(respuesta.body.total).toBe(500);
    expect(respuesta.body.noLeidas).toBe(250);
    expect(respuesta.body.notificaciones).toHaveLength(20);
    expect(duracion).toBeLessThan(2000);
  });
});
