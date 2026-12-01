import { randomUUID } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { vi } from 'vitest';
import { AppModule } from './../src/app.module.js';
import { PrismaService } from '@Prisma/services';
import { NotificacionesService } from '@Notificaciones/services';

const MS = 24 * 60 * 60 * 1000;
const hoy = new Date(
  `${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/El_Salvador', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())}T00:00:00.000Z`,
);
const dia = (n: number) => new Date(hoy.getTime() + (7 + n) * MS);
const txt = (d: Date) => d.toISOString().slice(0, 10);
const ddmmaaaa = (d: Date) =>
  `${txt(d).slice(8, 10)}/${txt(d).slice(5, 7)}/${txt(d).slice(0, 4)}`;

/**
 * Aviso al arrendador al solicitar una reserva (BE-22.1), con la aplicación
 * completa: comprueba que el listener queda registrado en `ReservasModule` y
 * que un fallo del servicio de avisos no afecta a la reserva.
 */
for (const fallo of [false, true]) {
  describe(`aviso por solicitud de reserva (e2e, ${fallo ? 'avisos fallan' : 'normal'})`, () => {
    let app: INestApplication;
    let prisma: PrismaService;
    const sfx = randomUUID().replaceAll('-', '').slice(0, 10);
    const mk = (n: string, rol: string) => ({
      nombreUsuario: `av${n}_${sfx}`,
      email: `av${n}_${sfx}@example.com`,
      password: 'Str0ngPass',
      rol,
    });
    const dueno = mk('d', 'ARRENDADOR'),
      inq = mk('i', 'ARRENDATARIO'),
      otro = mk('o', 'ARRENDADOR');
    let tInq = '',
      dId = '',
      iId = '',
      oId = '',
      bienId = '';
    const crear = vi
      .fn()
      .mockRejectedValue(new Error('servicio de avisos caído'));

    const reg = async (u: ReturnType<typeof mk>) => {
      await request(app.getHttpServer())
        .post('/api/v1/users')
        .send(u)
        .expect(201);
      const l = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: u.email, password: u.password })
        .expect(200);
      return {
        token: l.body.accessToken as string,
        id: l.body.user.id as string,
      };
    };

    beforeAll(async () => {
      let b = Test.createTestingModule({ imports: [AppModule] });
      if (fallo)
        b = b.overrideProvider(NotificacionesService).useValue({ crear });
      app = (await b.compile()).createNestApplication();
      app.setGlobalPrefix('api/v1');
      app.useGlobalPipes(
        new ValidationPipe({
          whitelist: true,
          forbidNonWhitelisted: true,
          transform: true,
        }),
      );
      await app.init();
      prisma = app.get(PrismaService);
      ({ id: dId } = await reg(dueno));
      ({ token: tInq, id: iId } = await reg(inq));
      ({ id: oId } = await reg(otro));
      bienId = (
        await prisma.bien.create({
          data: {
            arrendadorId: dId,
            tipo: 'PROPIEDAD',
            categoria: 'Casa',
            titulo: `Casa Aviso ${sfx}`,
            descripcion: 'x',
            precio: 50,
            unidadCobro: 'NOCHE',
            departamento: 'San Salvador',
            municipio: 'San Salvador',
          },
        })
      ).id;
    });
    afterAll(async () => {
      const ids = [dId, iId, oId].filter(Boolean);
      await prisma.reserva.deleteMany({ where: { bienId } });
      await prisma.notificacion.deleteMany({
        where: { destinatarioId: { in: ids } },
      });
      await prisma.bien.deleteMany({ where: { id: bienId } });
      await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } });
      await prisma.usuario.deleteMany({ where: { id: { in: ids } } });
      await app.close();
    });

    const solicitar = () =>
      request(app.getHttpServer())
        .post('/api/v1/reservas')
        .set('Authorization', `Bearer ${tInq}`)
        .send({ bienId, fechaInicio: txt(dia(10)), fechaFin: txt(dia(12)) });
    const esperar = async (f: () => Promise<number>, n: number) => {
      for (let i = 0; i < 40; i++) {
        if ((await f()) >= n) return;
        await new Promise((r) => setTimeout(r, 50));
      }
    };

    if (!fallo) {
      it('POST /reservas termina creando UN aviso NO_LEIDA solo para el dueño del bien', async () => {
        const res = await solicitar().expect(202);
        const reservaId = res.body.id as string;
        await esperar(
          () =>
            prisma.notificacion.count({ where: { referenciaId: reservaId } }),
          1,
        );
        const avisos = await prisma.notificacion.findMany({
          where: { referenciaId: reservaId },
        });
        expect(avisos).toHaveLength(1);
        const a = avisos[0];
        expect(a.destinatarioId).toBe(dId);
        expect(a.estado).toBe('NO_LEIDA');
        expect(a.moduloOrigen).toBe('RESERVAS');
        expect(a.titulo).toBe('Nueva solicitud de reserva');
        expect(a.tipoReferencia).toBe('RESERVA_SOLICITADA');
        expect(a.mensaje).toBe(
          `${inq.nombreUsuario} solicitó Casa Aviso ${sfx} del ${ddmmaaaa(dia(10))} al ${ddmmaaaa(dia(12))}.`,
        );
        expect(
          await prisma.notificacion.count({
            where: { destinatarioId: { in: [iId, oId] } },
          }),
        ).toBe(0);
        // el arrendador lo ve por la API de listado
        const dTok = (
          await request(app.getHttpServer())
            .post('/api/v1/auth/login')
            .send({ email: dueno.email, password: dueno.password })
        ).body.accessToken;
        const lista = await request(app.getHttpServer())
          .get('/api/v1/notificaciones')
          .set('Authorization', `Bearer ${dTok}`)
          .expect(200);
        expect(lista.body.noLeidas).toBe(1);
      });
    } else {
      it('si el servicio de avisos falla, igual responde 202 y la reserva queda EN_COLA', async () => {
        const res = await solicitar().expect(202);
        await esperar(async () => crear.mock.calls.length, 1);
        expect(crear).toHaveBeenCalledTimes(1);
        const r = await prisma.reserva.findUniqueOrThrow({
          where: { id: res.body.id },
        });
        expect(r.estado).toBe('EN_COLA');
        expect(
          await prisma.notificacion.count({ where: { destinatarioId: dId } }),
        ).toBe(0);
      });
    }
  });
}
