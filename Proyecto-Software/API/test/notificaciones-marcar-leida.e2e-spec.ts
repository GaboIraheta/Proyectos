import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configurarApp } from '../src/app.setup.js';
import { PrismaService } from '@Prisma/services';
import { EstadoNotificacion, ModuloOrigen, Rol } from '@PrismaClient';

describe('PATCH /api/v1/notificaciones/:id/leida (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const sfx = randomUUID().replaceAll('-', '').slice(0, 12);
  const mk = (n: string, rol: Rol) => ({
    nombreUsuario: `tm${n}_${sfx}`,
    email: `tm${n}_${sfx}@example.com`,
    password: 'Str0ngPass',
    rol,
  });
  const A = mk('a', Rol.ARRENDADOR),
    B = mk('b', Rol.ARRENDATARIO);
  let aId = '',
    bId = '',
    tA = '',
    tB = '';
  const reg = async (d: ReturnType<typeof mk>) => {
    const r = await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(d)
      .expect(201);
    const l = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: d.email, password: d.password })
      .expect(200);
    return { id: r.body.id as string, token: l.body.accessToken as string };
  };
  const nueva = (destinatarioId: string) =>
    prisma.notificacion.create({
      data: {
        destinatarioId,
        titulo: 't',
        mensaje: 'm',
        moduloOrigen: ModuloOrigen.RESERVAS,
        estado: EstadoNotificacion.NO_LEIDA,
      },
    });
  const patch = (id: string, token?: string) => {
    const r = request(app.getHttpServer()).patch(
      `/api/v1/notificaciones/${id}/leida`,
    );
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };

  beforeAll(async () => {
    const m = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = m.createNestApplication<NestExpressApplication>();
    configurarApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    ({ id: aId, token: tA } = await reg(A));
    ({ id: bId, token: tB } = await reg(B));
  });
  afterAll(async () => {
    const ids = [aId, bId].filter(Boolean);
    await prisma.notificacion.deleteMany({
      where: { destinatarioId: { in: ids } },
    });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } });
    await prisma.usuario.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  it('con 3 no leídas, marcar una devuelve noLeidas: 2', async () => {
    const [n1] = await Promise.all([nueva(aId), nueva(aId), nueva(aId)]);
    const res = await patch(n1.id, tA).expect(200);
    expect(res.body).toMatchObject({ id: n1.id, estado: 'LEIDA', noLeidas: 2 });
    expect(typeof res.body.leidaEn).toBe('string');
    expect(res.body.destinatarioId).toBeUndefined();
  });
  it('repetir conserva leidaEn y updatedAt', async () => {
    const n = await nueva(bId);
    const r1 = await patch(n.id, tB).expect(200);
    const db1 = await prisma.notificacion.findUniqueOrThrow({
      where: { id: n.id },
    });
    await new Promise((r) => setTimeout(r, 30));
    const r2 = await patch(n.id, tB).expect(200);
    const db2 = await prisma.notificacion.findUniqueOrThrow({
      where: { id: n.id },
    });
    expect(r2.body.leidaEn).toBe(r1.body.leidaEn);
    expect(db2.updatedAt.getTime()).toBe(db1.updatedAt.getTime());
  });
  it('ajena -> 404 y sin modificar', async () => {
    const n = await nueva(bId);
    await patch(n.id, tA).expect(404);
    const db = await prisma.notificacion.findUniqueOrThrow({
      where: { id: n.id },
    });
    expect(db.estado).toBe('NO_LEIDA');
    expect(db.leidaEn).toBeNull();
  });
  it('inexistente -> 404', async () => {
    await patch(randomUUID(), tA).expect(404);
  });
  it('id mal formado -> 400', async () => {
    await patch('no-es-uuid', tA).expect(400);
  });
  it('sin token -> 401', async () => {
    await patch(randomUUID()).expect(401);
  });
  it('carrera: 5 PATCH simultáneos -> todos 200, mismo leidaEn', async () => {
    const n = await nueva(aId);
    const rs = await Promise.all(
      Array.from({ length: 5 }, () => patch(n.id, tA)),
    );
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(rs.map((r) => r.body.leidaEn)).size).toBe(1);
  });
  it('el GET sigue funcionando junto al PATCH', async () => {
    const r = await request(app.getHttpServer())
      .get('/api/v1/notificaciones')
      .set('Authorization', `Bearer ${tA}`)
      .expect(200);
    expect(r.body.noLeidas).toBe(2);
  });
});
