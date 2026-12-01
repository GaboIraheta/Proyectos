import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { crearApp } from './helpers/crear-app.js';
import { PrismaService } from '@Prisma/services';

/**
 * Consulta de disponibilidad contra la base real (DATABASE_URL).
 *
 * Crea un usuario, dos bienes y sus reservas y bloqueos con sufijo único, y lo
 * borra todo al final. Las fechas están en 2030 para no chocar con datos reales.
 */
describe('GET /bienes/:bienId/disponibilidad (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const sufijo = Date.now().toString(36);
  const usuario = {
    nombreUsuario: `disp_${sufijo}`,
    email: `disp_${sufijo}@example.com`,
    password: 'Str0ngPass',
    rol: 'ARRENDADOR',
  };

  let accessToken = '';
  let usuarioId = '';
  let bienId = '';
  let bienInactivoId = '';

  /** Día de 2030 a partir del 1 de enero: dia(0) = 2030-01-01. */
  const dia = (offset: number) => new Date(Date.UTC(2030, 0, 1 + offset));
  const texto = (fecha: Date) => fecha.toISOString().slice(0, 10);

  const datosBien = (titulo: string, estado: 'ACTIVA' | 'INACTIVA') => ({
    arrendadorId: usuarioId,
    tipo: 'PROPIEDAD' as const,
    categoria: 'Casa',
    titulo,
    descripcion: 'Bien de prueba e2e',
    precio: 50,
    unidadCobro: 'NOCHE' as const,
    departamento: 'San Salvador',
    municipio: 'San Salvador',
    estado,
  });

  const consultar = (id: string, query = '') =>
    request(app.getHttpServer())
      .get(`/api/v1/bienes/${id}/disponibilidad${query}`)
      .set('Authorization', `Bearer ${accessToken}`);

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);

    await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(usuario)
      .expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: usuario.email, password: usuario.password })
      .expect(200);
    accessToken = login.body.accessToken as string;
    usuarioId = login.body.user.id as string;

    bienId = (
      await prisma.bien.create({ data: datosBien(`Bien ${sufijo}`, 'ACTIVA') })
    ).id;
    bienInactivoId = (
      await prisma.bien.create({
        data: datosBien(`Inactivo ${sufijo}`, 'INACTIVA'),
      })
    ).id;

    const reserva = (
      inicio: Date,
      fin: Date,
      estado:
        | 'CONFIRMADA'
        | 'EN_COLA'
        | 'RECHAZADA'
        | 'CANCELADA'
        | 'EN_CURSO'
        | 'FINALIZADA',
    ) => ({
      bienId,
      arrendatarioId: usuarioId,
      fechaInicio: inicio,
      fechaFin: fin,
      estado,
    });

    await prisma.reserva.createMany({
      data: [
        // Empieza antes de la ventana y termina dentro: debe aparecer.
        reserva(new Date(Date.UTC(2029, 11, 30)), dia(1), 'CONFIRMADA'),
        // 25 reservas que ocupan días: cada 10 días, de 2 días.
        ...Array.from({ length: 25 }, (_, i) =>
          reserva(dia(9 + i * 10), dia(10 + i * 10), 'CONFIRMADA'),
        ),
        // Solapan con la primera de las 25 pero no ocupan días: no deben salir.
        reserva(dia(9), dia(10), 'EN_COLA'),
        reserva(dia(9), dia(10), 'RECHAZADA'),
        reserva(dia(9), dia(10), 'CANCELADA'),
        // Fuera de la ventana consultada.
        reserva(
          new Date(Date.UTC(2031, 5, 1)),
          new Date(Date.UTC(2031, 5, 3)),
          'CONFIRMADA',
        ),
      ],
    });
    await prisma.bloqueoFecha.createMany({
      data: Array.from({ length: 25 }, (_, i) => ({
        bienId,
        fechaInicio: dia(14 + i * 10),
        fechaFin: dia(15 + i * 10),
      })),
    });
  });

  afterAll(async () => {
    // Si beforeAll falló antes de crear los bienes, los ids siguen vacíos y
    // filtrar por una columna UUID con '' lanzaría un segundo error que taparía
    // el original.
    if (bienId) {
      await prisma.reserva.deleteMany({ where: { bienId } });
    }
    const ids = [bienId, bienInactivoId].filter(Boolean);
    if (ids.length > 0) {
      await prisma.bien.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.usuario.deleteMany({ where: { email: usuario.email } });
    await app.close();
  });

  it('devuelve 200 con los rangos reservados y bloqueados, sin datos del arrendatario', async () => {
    const res = await consultar(
      bienId,
      '?desde=2030-01-01&hasta=2030-12-31',
    ).expect(200);

    expect(res.body.bienId).toBe(bienId);
    // 1 que cruza el inicio + 25 confirmadas dentro de la ventana.
    expect(res.body.reservados).toHaveLength(26);
    expect(res.body.reservados[0]).toEqual({
      fechaInicio: '2029-12-30',
      fechaFin: texto(dia(1)),
    });
    expect(res.body.reservados[1]).toEqual({
      fechaInicio: texto(dia(9)),
      fechaFin: texto(dia(10)),
    });
    expect(res.body.bloqueados).toHaveLength(25);
    expect(res.body.bloqueados[0]).toEqual({
      fechaInicio: texto(dia(14)),
      fechaFin: texto(dia(15)),
    });

    for (const rango of [...res.body.reservados, ...res.body.bloqueados]) {
      expect(Object.keys(rango).sort()).toEqual(['fechaFin', 'fechaInicio']);
    }
    expect(JSON.stringify(res.body)).not.toContain(usuarioId);
  });

  it('no muestra EN_COLA, RECHAZADA ni CANCELADA', async () => {
    const res = await consultar(
      bienId,
      `?desde=${texto(dia(9))}&hasta=${texto(dia(10))}`,
    ).expect(200);

    // Solapan tres reservas que no ocupan días y una CONFIRMADA: solo sale esta.
    expect(res.body.reservados).toEqual([
      { fechaInicio: texto(dia(9)), fechaFin: texto(dia(10)) },
    ]);
  });

  it('no devuelve reservas fuera de la ventana', async () => {
    const res = await consultar(
      bienId,
      `?desde=${texto(dia(158))}&hasta=${texto(dia(162))}`,
    ).expect(200);

    // Solo la reserva de dia(159) a dia(160); las vecinas quedan fuera.
    expect(res.body.reservados).toEqual([
      { fechaInicio: texto(dia(159)), fechaFin: texto(dia(160)) },
    ]);
  });

  it('sin fechas devuelve 200 con la forma esperada', async () => {
    const res = await consultar(bienId).expect(200);

    // Solo la forma: el contenido depende de qué día sea "hoy". El valor por
    // defecto de `desde` se prueba de forma determinista en el servicio.
    expect(res.body.bienId).toBe(bienId);
    expect(Array.isArray(res.body.reservados)).toBe(true);
    expect(Array.isArray(res.body.bloqueados)).toBe(true);
  });

  it('responde 400 con una ventana mayor a 12 meses', async () => {
    await consultar(bienId, '?desde=2030-01-01&hasta=2031-01-01').expect(400);
  });

  it.each([
    ['formato inválido', '?desde=01-01-2030'],
    ['día inexistente', '?desde=2030-02-30'],
    ['hasta anterior a desde', '?desde=2030-02-10&hasta=2030-02-01'],
    ['parámetro desconocido', '?desde=2030-01-01&foo=1'],
  ])('responde 400 con %s', async (_caso, query) => {
    await consultar(bienId, query).expect(400);
  });

  it('responde 400 si el id del bien no es un UUID', async () => {
    await consultar('no-es-uuid').expect(400);
  });

  it('responde 401 sin sesión', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/bienes/${bienId}/disponibilidad`)
      .expect(401);
  });

  it('responde 404 si el bien no existe', async () => {
    await consultar('00000000-0000-4000-8000-000000000000').expect(404);
  });

  it('responde 404 si el bien está inactivo', async () => {
    await consultar(bienInactivoId).expect(404);
  });
});
