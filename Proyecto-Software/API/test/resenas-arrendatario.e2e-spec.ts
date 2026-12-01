import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '@Prisma/services';
import type { EstadoReserva } from '@PrismaClient';
import { crearApp } from './helpers/crear-app.js';

/**
 * Calificación del arrendatario y su promedio (H16, BE-16.1) contra la base
 * real (DATABASE_URL).
 *
 * Cada reserva de prueba tiene su propio bien: la base impide solapar
 * reservas finalizadas del mismo bien, y así cada caso es independiente. Las
 * pruebas del promedio usan su propio arrendatario para que las demás no lo
 * alteren. Todo lleva un sufijo único y se borra al final.
 */
describe('POST /reservas/:reservaId/resenas/arrendatario (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const sufijo = Date.now().toString(36);
  const password = 'Str0ngPass';
  const usuario = (prefijo: string, rol: string) => ({
    nombreUsuario: `${prefijo}_${sufijo}`,
    email: `${prefijo}_${sufijo}@example.com`,
    password,
    rol,
  });
  const dueno = usuario('cal_dueno', 'ARRENDADOR');
  const otroDueno = usuario('cal_otro', 'ARRENDADOR');
  const inquilino = usuario('cal_inq', 'ARRENDATARIO');
  const inquilinoPromedio = usuario('cal_prom', 'ARRENDATARIO');
  const usuarios = [dueno, otroDueno, inquilino, inquilinoPromedio];

  let tokenDueno = '';
  let tokenOtroDueno = '';
  let tokenInquilino = '';
  let duenoId = '';
  let otroDuenoId = '';
  let inquilinoId = '';
  let inquilinoPromedioId = '';

  const MS_POR_DIA = 24 * 60 * 60 * 1000;

  const registrarse = async (datos: ReturnType<typeof usuario>) => {
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(datos)
      .expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: datos.email, password: datos.password })
      .expect(200);
    return {
      token: login.body.accessToken as string,
      id: login.body.user.id as string,
    };
  };

  /**
   * Crea un bien y una reserva. Por defecto el bien es del dueño, la reserva
   * del inquilino y está FINALIZADA desde hace `diasDesdeFinalizacion` días.
   */
  const crearReserva = async ({
    estado = 'FINALIZADA',
    diasDesdeFinalizacion = 2,
    arrendadorId = duenoId,
    arrendatarioId = inquilinoId,
  }: {
    estado?: EstadoReserva;
    diasDesdeFinalizacion?: number;
    arrendadorId?: string;
    arrendatarioId?: string;
  } = {}) => {
    const bien = await prisma.bien.create({
      data: {
        arrendadorId,
        tipo: 'PROPIEDAD',
        categoria: 'Casa',
        titulo: `Bien calificacion ${sufijo}`,
        descripcion: 'Bien de prueba e2e',
        precio: 30,
        unidadCobro: 'DIA',
        departamento: 'San Salvador',
        municipio: 'San Salvador',
      },
    });
    const reserva = await prisma.reserva.create({
      data: {
        bienId: bien.id,
        arrendatarioId,
        fechaInicio: new Date(Date.UTC(2026, 9, 1)),
        fechaFin: new Date(Date.UTC(2026, 9, 3)),
        estado,
        finalizadaEn:
          estado === 'FINALIZADA'
            ? new Date(Date.now() - diasDesdeFinalizacion * MS_POR_DIA)
            : null,
      },
    });
    return reserva.id;
  };

  const ruta = (reservaId: string) =>
    `/api/v1/reservas/${reservaId}/resenas/arrendatario`;

  const calificar = (
    reservaId: string,
    cuerpo: Record<string, unknown> = { puntuacion: 4, comentario: 'Bien.' },
    token: string | null = tokenDueno,
  ) => {
    const peticion = request(app.getHttpServer()).post(ruta(reservaId));
    if (token) peticion.set('Authorization', `Bearer ${token}`);
    return peticion.send(cuerpo);
  };

  const resenasDe = (reservaId: string) =>
    prisma.resena.findMany({ where: { reservaId } });

  /** Promedio calculado a mano desde la base, para comparar con la API. */
  const promedioManual = async (arrendatarioId: string) => {
    const resenas = await prisma.resena.findMany({
      where: { tipo: 'ARRENDATARIO', reserva: { arrendatarioId } },
      select: { puntuacion: true },
    });
    const suma = resenas.reduce((total, r) => total + r.puntuacion, 0);
    return {
      promedio: Math.round((suma / resenas.length) * 10) / 10,
      total: resenas.length,
    };
  };

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);

    ({ token: tokenDueno, id: duenoId } = await registrarse(dueno));
    ({ token: tokenOtroDueno, id: otroDuenoId } = await registrarse(otroDueno));
    ({ token: tokenInquilino, id: inquilinoId } = await registrarse(inquilino));
    ({ id: inquilinoPromedioId } = await registrarse(inquilinoPromedio));
  });

  afterAll(async () => {
    // Si beforeAll falló a medias, `prisma` y los ids pueden no existir.
    try {
      const duenos = [duenoId, otroDuenoId].filter(Boolean);
      if (prisma && duenos.length > 0) {
        const deLosBienes = { bien: { arrendadorId: { in: duenos } } };
        await prisma.resena.deleteMany({ where: { reserva: deLosBienes } });
        await prisma.reserva.deleteMany({ where: deLosBienes });
        await prisma.bien.deleteMany({
          where: { arrendadorId: { in: duenos } },
        });
      }
      if (prisma) {
        await prisma.usuario.deleteMany({
          where: { email: { in: usuarios.map((u) => u.email) } },
        });
      }
    } finally {
      await app?.close();
    }
  });

  describe('registro válido', () => {
    it('responde 201, guarda la reseña ARRENDATARIO con el arrendador como autor', async () => {
      const reservaId = await crearReserva();

      const res = await calificar(reservaId, {
        puntuacion: 5,
        comentario: '  Cuidó todo.  ',
      }).expect(201);

      expect(res.body).toEqual({
        resenaId: expect.any(String),
        promedioArrendatario: expect.any(Number),
        totalCalificaciones: expect.any(Number),
        creadaEn: expect.any(String),
      });
      expect(new Date(res.body.creadaEn).toISOString()).toBe(res.body.creadaEn);
      expect(await resenasDe(reservaId)).toEqual([
        expect.objectContaining({
          id: res.body.resenaId,
          autorId: duenoId,
          tipo: 'ARRENDATARIO',
          puntuacion: 5,
          comentario: 'Cuidó todo.',
        }),
      ]);
    });

    it('el comentario es opcional', async () => {
      const reservaId = await crearReserva();

      await calificar(reservaId, { puntuacion: 3 }).expect(201);

      expect(await resenasDe(reservaId)).toEqual([
        expect.objectContaining({ puntuacion: 3, comentario: null }),
      ]);
    });

    it('el día 14 desde la devolución todavía se puede calificar', async () => {
      const reservaId = await crearReserva({ diasDesdeFinalizacion: 14 });

      await calificar(reservaId).expect(201);
    });
  });

  describe('promedio', () => {
    it('acumula las calificaciones de todas las reservas del arrendatario y coincide con el cálculo manual', async () => {
      const deInquilinoPromedio = { arrendatarioId: inquilinoPromedioId };
      const primera = await crearReserva(deInquilinoPromedio);
      // Otro arrendador también lo calificó: cuenta para el promedio.
      const deOtroDueno = await crearReserva({
        ...deInquilinoPromedio,
        arrendadorId: otroDuenoId,
      });
      const tercera = await crearReserva(deInquilinoPromedio);

      const una = await calificar(primera, { puntuacion: 5 }).expect(201);
      expect(una.body).toMatchObject({
        promedioArrendatario: 5,
        totalCalificaciones: 1,
      });

      const dos = await calificar(
        deOtroDueno,
        { puntuacion: 4 },
        tokenOtroDueno,
      ).expect(201);
      expect(dos.body).toMatchObject({
        promedioArrendatario: 4.5,
        totalCalificaciones: 2,
      });

      // (5 + 4 + 4) / 3 = 4.333… → 4.3
      const tres = await calificar(tercera, { puntuacion: 4 }).expect(201);
      expect(tres.body).toMatchObject({
        promedioArrendatario: 4.3,
        totalCalificaciones: 3,
      });

      const manual = await promedioManual(inquilinoPromedioId);
      expect(tres.body.promedioArrendatario).toBe(manual.promedio);
      expect(tres.body.totalCalificaciones).toBe(manual.total);
    });

    it('las reseñas que escribe el arrendatario (bien y arrendador) no cuentan para su promedio', async () => {
      const antes = await promedioManual(inquilinoPromedioId);
      const reservaId = await crearReserva({
        arrendatarioId: inquilinoPromedioId,
      });
      await prisma.resena.createMany({
        data: [
          {
            reservaId,
            autorId: inquilinoPromedioId,
            tipo: 'BIEN',
            puntuacion: 1,
          },
          {
            reservaId,
            autorId: inquilinoPromedioId,
            tipo: 'ARRENDADOR',
            puntuacion: 1,
          },
        ],
      });

      // (5 + 4 + 4 + 5) / 4 = 4.5
      const res = await calificar(reservaId, { puntuacion: 5 }).expect(201);

      expect(res.body).toMatchObject({
        promedioArrendatario: 4.5,
        totalCalificaciones: antes.total + 1,
      });
    });
  });

  describe('reglas de la reserva', () => {
    it('409 en un segundo envío, sin cambiar el promedio', async () => {
      const reservaId = await crearReserva({
        arrendatarioId: inquilinoPromedioId,
      });
      await calificar(reservaId, { puntuacion: 3 }).expect(201);
      const antes = await promedioManual(inquilinoPromedioId);

      const res = await calificar(reservaId, { puntuacion: 1 }).expect(409);

      expect(res.body.message).toBe(
        'Esta reserva ya tiene calificación del arrendatario.',
      );
      expect(await resenasDe(reservaId)).toHaveLength(1);
      expect(await promedioManual(inquilinoPromedioId)).toEqual(antes);
    });

    it('de dos envíos simultáneos solo uno se guarda: [201, 409]', async () => {
      const reservaId = await crearReserva();

      const respuestas = await Promise.all([
        calificar(reservaId),
        calificar(reservaId),
      ]);

      expect(respuestas.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
      expect(await resenasDe(reservaId)).toHaveLength(1);
    });

    it.each(['EN_CURSO', 'CONFIRMADA'] as const)(
      '422 si la reserva está %s, sin guardar nada',
      async (estado) => {
        const reservaId = await crearReserva({ estado });

        await calificar(reservaId).expect(422);

        expect(await resenasDe(reservaId)).toHaveLength(0);
      },
    );

    it('422 el día 15 desde la devolución, sin guardar nada', async () => {
      const reservaId = await crearReserva({ diasDesdeFinalizacion: 15 });

      const res = await calificar(reservaId).expect(422);

      expect(res.body.message).toBe(
        'El plazo de 14 días desde la devolución para calificar al arrendatario ya venció.',
      );
      expect(await resenasDe(reservaId)).toHaveLength(0);
    });
  });

  describe('permisos', () => {
    it('404 si el bien de la reserva es de otro arrendador, sin guardar nada', async () => {
      const reservaId = await crearReserva();

      await calificar(reservaId, undefined, tokenOtroDueno).expect(404);

      expect(await resenasDe(reservaId)).toHaveLength(0);
    });

    it('404 si la reserva no existe', async () => {
      await calificar('99999999-9999-4999-8999-999999999999').expect(404);
    });

    it('403 para un arrendatario, aunque sea el de la reserva', async () => {
      const reservaId = await crearReserva();

      await calificar(reservaId, undefined, tokenInquilino).expect(403);

      expect(await resenasDe(reservaId)).toHaveLength(0);
    });

    it('401 sin token', async () => {
      const reservaId = await crearReserva();

      await calificar(reservaId, undefined, null).expect(401);
    });
  });

  describe('validación', () => {
    it.each([
      ['sin puntuación', {}],
      ['puntuación 0', { puntuacion: 0 }],
      ['puntuación 6', { puntuacion: 6 }],
      ['puntuación decimal', { puntuacion: 3.5 }],
      ['puntuación como texto', { puntuacion: '4' }],
      [
        'comentario de 501 caracteres',
        { puntuacion: 4, comentario: 'a'.repeat(501) },
      ],
      ['comentario que no es texto', { puntuacion: 4, comentario: 12 }],
      ['campo no permitido', { puntuacion: 4, autorId: 'x' }],
    ])('400 con %s, sin guardar nada', async (_caso, cuerpo) => {
      const reservaId = await crearReserva();

      await calificar(reservaId, cuerpo).expect(400);

      expect(await resenasDe(reservaId)).toHaveLength(0);
    });

    it('acepta un comentario de exactamente 500 caracteres', async () => {
      const reservaId = await crearReserva();

      await calificar(reservaId, {
        puntuacion: 4,
        comentario: 'a'.repeat(500),
      }).expect(201);
    });

    it('400 si el id no es un UUID', async () => {
      await calificar('no-es-uuid').expect(400);
    });
  });

  describe('las reseñas no se editan ni se borran', () => {
    // Cada ruta anuncia sus propios métodos: la calificación del arrendatario
    // también se consulta con GET; las reseñas del bien y del arrendador solo
    // se registran con POST.
    it.each([
      ['PUT', '/resenas/arrendatario', 'GET, POST'],
      ['DELETE', '/resenas/arrendatario', 'GET, POST'],
      ['PUT', '/resenas', 'POST'],
      ['DELETE', '/resenas', 'POST'],
    ] as const)(
      '%s %s responde 405 con Allow: %s',
      async (metodo, sufijoRuta, allow) => {
        const reservaId = await crearReserva();
        await calificar(reservaId).expect(201);
        const url = `/api/v1/reservas/${reservaId}${sufijoRuta}`;
        const servidor = request(app.getHttpServer());
        const peticion =
          metodo === 'PUT' ? servidor.put(url) : servidor.delete(url);

        const res = await peticion
          .set('Authorization', `Bearer ${tokenDueno}`)
          .send({ puntuacion: 1 })
          .expect(405);

        expect(res.headers.allow).toBe(allow);
        expect(await resenasDe(reservaId)).toEqual([
          expect.objectContaining({ puntuacion: 4 }),
        ]);
      },
    );

    it('responde 405 también sin sesión', async () => {
      const reservaId = await crearReserva();

      const res = await request(app.getHttpServer())
        .delete(ruta(reservaId))
        .expect(405);

      expect(res.headers.allow).toBe('GET, POST');
    });
  });
});

describe('GET /reservas/:reservaId/resenas/arrendatario (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const sufijo = `${Date.now().toString(36)}g`;
  const password = 'Str0ngPass';
  const usuario = (prefijo: string, rol: string) => ({
    nombreUsuario: `${prefijo}_${sufijo}`,
    email: `${prefijo}_${sufijo}@example.com`,
    password,
    rol,
  });
  const dueno = usuario('cg_dueno', 'ARRENDADOR');
  const otroDueno = usuario('cg_otro', 'ARRENDADOR');
  const inquilino = usuario('cg_inq', 'ARRENDATARIO');
  const sinCalificar = usuario('cg_sin', 'ARRENDATARIO');
  const usuarios = [dueno, otroDueno, inquilino, sinCalificar];

  let tokenDueno = '';
  let tokenOtroDueno = '';
  let tokenInquilino = '';
  let duenoId = '';
  let otroDuenoId = '';
  let inquilinoId = '';
  let sinCalificarId = '';

  const MS_POR_DIA = 24 * 60 * 60 * 1000;
  const NO_EXISTE = '99999999-9999-4999-8999-999999999999';

  const registrarse = async (datos: ReturnType<typeof usuario>) => {
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(datos)
      .expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: datos.email, password: datos.password })
      .expect(200);
    return {
      token: login.body.accessToken as string,
      id: login.body.user.id as string,
    };
  };

  /** Bien propio y reserva; por defecto FINALIZADA hace 2 días, del inquilino. */
  const crearReserva = async ({
    estado = 'FINALIZADA',
    diasDesdeFinalizacion = 2,
    arrendadorId = duenoId,
    arrendatarioId = inquilinoId,
  }: {
    estado?: EstadoReserva;
    diasDesdeFinalizacion?: number;
    arrendadorId?: string;
    arrendatarioId?: string;
  } = {}) => {
    const bien = await prisma.bien.create({
      data: {
        arrendadorId,
        tipo: 'PROPIEDAD',
        categoria: 'Casa',
        titulo: `Bien consulta calificacion ${sufijo}`,
        descripcion: 'Bien de prueba e2e',
        precio: 30,
        unidadCobro: 'DIA',
        departamento: 'San Salvador',
        municipio: 'San Salvador',
      },
    });
    const reserva = await prisma.reserva.create({
      data: {
        bienId: bien.id,
        arrendatarioId,
        fechaInicio: new Date(Date.UTC(2026, 9, 1)),
        fechaFin: new Date(Date.UTC(2026, 9, 3)),
        estado,
        finalizadaEn:
          estado === 'FINALIZADA'
            ? new Date(Date.now() - diasDesdeFinalizacion * MS_POR_DIA)
            : null,
      },
    });
    return reserva.id;
  };

  const ruta = (reservaId: string) =>
    `/api/v1/reservas/${reservaId}/resenas/arrendatario`;

  const consultar = (reservaId: string, token: string | null = tokenDueno) => {
    const peticion = request(app.getHttpServer()).get(ruta(reservaId));
    if (token) peticion.set('Authorization', `Bearer ${token}`);
    return peticion;
  };

  const calificar = (
    reservaId: string,
    cuerpo: Record<string, unknown>,
    token = tokenDueno,
  ) =>
    request(app.getHttpServer())
      .post(ruta(reservaId))
      .set('Authorization', `Bearer ${token}`)
      .send(cuerpo);

  /** Reseña ARRENDATARIO escrita directo en la base (por ejemplo, fuera de plazo). */
  const guardarCalificacion = (
    reservaId: string,
    puntuacion: number,
    autorId = duenoId,
  ) =>
    prisma.resena.create({
      data: { reservaId, autorId, tipo: 'ARRENDATARIO', puntuacion },
    });

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);

    ({ token: tokenDueno, id: duenoId } = await registrarse(dueno));
    ({ token: tokenOtroDueno, id: otroDuenoId } = await registrarse(otroDueno));
    ({ token: tokenInquilino, id: inquilinoId } = await registrarse(inquilino));
    ({ id: sinCalificarId } = await registrarse(sinCalificar));
  });

  afterAll(async () => {
    // Si beforeAll falló a medias, `prisma` y los ids pueden no existir.
    try {
      const duenos = [duenoId, otroDuenoId].filter(Boolean);
      if (prisma && duenos.length > 0) {
        const deLosBienes = { bien: { arrendadorId: { in: duenos } } };
        await prisma.resena.deleteMany({ where: { reserva: deLosBienes } });
        await prisma.reserva.deleteMany({ where: deLosBienes });
        await prisma.bien.deleteMany({
          where: { arrendadorId: { in: duenos } },
        });
      }
      if (prisma) {
        await prisma.usuario.deleteMany({
          where: { email: { in: usuarios.map((u) => u.email) } },
        });
      }
    } finally {
      await app?.close();
    }
  });

  describe('contenido', () => {
    it('sin calificaciones: resena null, promedio null y total 0', async () => {
      const reservaId = await crearReserva({ arrendatarioId: sinCalificarId });

      const res = await consultar(reservaId).expect(200);

      expect(res.body).toEqual({
        resena: null,
        promedioArrendatario: null,
        totalCalificaciones: 0,
      });
    });

    it('CA1 y CA4: un GET inmediato tras el POST devuelve la misma reseña, fecha, promedio y total', async () => {
      const reservaId = await crearReserva();
      const post = await calificar(reservaId, {
        puntuacion: 4,
        comentario: '  Cuidó todo.  ',
      }).expect(201);

      const res = await consultar(reservaId).expect(200);

      expect(res.body).toEqual({
        resena: {
          resenaId: post.body.resenaId,
          puntuacion: 4,
          comentario: 'Cuidó todo.',
          creadaEn: post.body.creadaEn,
        },
        promedioArrendatario: post.body.promedioArrendatario,
        totalCalificaciones: post.body.totalCalificaciones,
      });
      expect(new Date(res.body.resena.creadaEn).toISOString()).toBe(
        res.body.resena.creadaEn,
      );
    });

    it('no expone datos personales del arrendatario ni del arrendador', async () => {
      const reservaId = await crearReserva();
      await calificar(reservaId, { puntuacion: 5 }).expect(201);

      const res = await consultar(reservaId).expect(200);

      const cuerpo = JSON.stringify(res.body);
      for (const dato of [
        inquilinoId,
        inquilino.email,
        inquilino.nombreUsuario,
        duenoId,
        dueno.email,
        dueno.nombreUsuario,
      ]) {
        expect(cuerpo).not.toContain(dato);
      }
    });

    it('una calificación sin comentario lo devuelve como null', async () => {
      const reservaId = await crearReserva();
      await calificar(reservaId, { puntuacion: 3 }).expect(201);

      const res = await consultar(reservaId).expect(200);

      expect(res.body.resena).toMatchObject({
        puntuacion: 3,
        comentario: null,
      });
    });

    it('varias calificaciones del mismo arrendatario, de dos arrendadores: promedio y total de todas', async () => {
      const primera = await crearReserva();
      const deOtroDueno = await crearReserva({ arrendadorId: otroDuenoId });
      // Se cuentan las que ya tenía el inquilino por las pruebas anteriores.
      await calificar(primera, { puntuacion: 5 }).expect(201);
      const ultima = await calificar(
        deOtroDueno,
        { puntuacion: 2 },
        tokenOtroDueno,
      ).expect(201);

      const res = await consultar(primera).expect(200);

      const todas = await prisma.resena.findMany({
        where: {
          tipo: 'ARRENDATARIO',
          reserva: { arrendatarioId: inquilinoId },
        },
        select: { puntuacion: true },
      });
      const suma = todas.reduce((total, r) => total + r.puntuacion, 0);
      expect(res.body.resena).toMatchObject({ puntuacion: 5 });
      expect(res.body.totalCalificaciones).toBe(todas.length);
      expect(res.body.promedioArrendatario).toBe(
        Math.round((suma / todas.length) * 10) / 10,
      );
      expect(res.body.promedioArrendatario).toBe(
        ultima.body.promedioArrendatario,
      );
    });

    it('CA2: una reserva sin reseña conserva el promedio y total reales de las otras reservas del arrendatario', async () => {
      const calificada = await crearReserva();
      await calificar(calificada, { puntuacion: 4 }).expect(201);
      const conCalificacion = await consultar(calificada).expect(200);
      const sinResena = await crearReserva();

      const res = await consultar(sinResena).expect(200);

      expect(res.body).toEqual({
        resena: null,
        promedioArrendatario: conCalificacion.body.promedioArrendatario,
        totalCalificaciones: conCalificacion.body.totalCalificaciones,
      });
      expect(res.body.totalCalificaciones).toBeGreaterThan(0);
    });

    it('las reseñas del bien y del arrendador de la misma reserva no se devuelven ni cuentan', async () => {
      const reservaId = await crearReserva({ arrendatarioId: sinCalificarId });
      await prisma.resena.createMany({
        data: [
          {
            reservaId,
            autorId: sinCalificarId,
            tipo: 'BIEN',
            puntuacion: 1,
          },
          {
            reservaId,
            autorId: sinCalificarId,
            tipo: 'ARRENDADOR',
            puntuacion: 1,
          },
        ],
      });

      const res = await consultar(reservaId).expect(200);

      expect(res.body).toEqual({
        resena: null,
        promedioArrendatario: null,
        totalCalificaciones: 0,
      });
    });
  });

  describe('sin las reglas del POST', () => {
    it('se consulta después del plazo de 14 días', async () => {
      const reservaId = await crearReserva({ diasDesdeFinalizacion: 40 });
      const resena = await guardarCalificacion(reservaId, 5);

      const res = await consultar(reservaId).expect(200);

      expect(res.body.resena).toMatchObject({
        resenaId: resena.id,
        puntuacion: 5,
      });
    });

    it.each(['EN_CURSO', 'CONFIRMADA', 'EN_COLA'] as const)(
      'se consulta una reserva %s (todavía sin calificación)',
      async (estado) => {
        const reservaId = await crearReserva({ estado });

        const res = await consultar(reservaId).expect(200);

        expect(res.body.resena).toBeNull();
        expect(res.body.totalCalificaciones).toEqual(expect.any(Number));
      },
    );
  });

  describe('solo lectura', () => {
    it('no crea, modifica ni borra reseñas, ni cambia la reserva', async () => {
      const reservaId = await crearReserva();
      await calificar(reservaId, { puntuacion: 4 }).expect(201);
      const sinResena = await crearReserva();
      const resenasAntes = await prisma.resena.findMany({
        orderBy: { id: 'asc' },
      });
      const reservasAntes = await prisma.reserva.findMany({
        where: { id: { in: [reservaId, sinResena] } },
        orderBy: { id: 'asc' },
      });

      await consultar(reservaId).expect(200);
      await consultar(sinResena).expect(200);
      await consultar(reservaId, tokenOtroDueno).expect(404);

      expect(await prisma.resena.findMany({ orderBy: { id: 'asc' } })).toEqual(
        resenasAntes,
      );
      expect(
        await prisma.reserva.findMany({
          where: { id: { in: [reservaId, sinResena] } },
          orderBy: { id: 'asc' },
        }),
      ).toEqual(reservasAntes);
    });

    it('tras consultar, el POST de una reserva sin reseña sigue funcionando', async () => {
      const reservaId = await crearReserva();
      await consultar(reservaId).expect(200);

      await calificar(reservaId, { puntuacion: 4 }).expect(201);
      const res = await consultar(reservaId).expect(200);

      expect(res.body.resena).toMatchObject({ puntuacion: 4 });
    });
  });

  describe('permisos', () => {
    it('404 si el bien es de otro arrendador, con el mismo mensaje que una reserva inexistente y sin datos', async () => {
      const reservaId = await crearReserva();
      await calificar(reservaId, { puntuacion: 5 }).expect(201);

      const ajena = await consultar(reservaId, tokenOtroDueno).expect(404);
      const inexistente = await consultar(NO_EXISTE).expect(404);

      expect(ajena.body.message).toBe('La reserva no existe.');
      expect(ajena.body).toEqual(inexistente.body);
      expect(JSON.stringify(ajena.body)).not.toMatch(
        /resena|promedio|puntuacion|totalCalificaciones/,
      );
    });

    it('404 si la reserva no existe', async () => {
      const res = await consultar(NO_EXISTE).expect(404);

      expect(res.body.message).toBe('La reserva no existe.');
    });

    it('403 para un arrendatario, aunque sea el de la reserva', async () => {
      const reservaId = await crearReserva();

      await consultar(reservaId, tokenInquilino).expect(403);
    });

    it('401 sin token', async () => {
      const reservaId = await crearReserva();

      await consultar(reservaId, null).expect(401);
    });

    it('400 si el id no es un UUID', async () => {
      await consultar('no-es-uuid').expect(400);
    });
  });
});
