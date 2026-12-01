import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '@Prisma/services';
import { ResenaRepository } from '@Resenas/repositories';
import type { EstadoReserva } from '@PrismaClient';
import { crearApp } from './helpers/crear-app.js';

/**
 * Reseñas del bien y del arrendador (H15, BE-15.1) contra la base real
 * (DATABASE_URL).
 *
 * Cada reserva de prueba tiene su propio bien: la base impide solapar
 * reservas finalizadas del mismo bien, y así cada caso es independiente. Todo
 * lleva un sufijo único y se borra al final.
 */
describe('POST /reservas/:reservaId/resenas (e2e)', () => {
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
  const dueno = usuario('res_dueno', 'ARRENDADOR');
  const inquilino = usuario('res_inq', 'ARRENDATARIO');
  const ajeno = usuario('res_ajeno', 'ARRENDATARIO');

  let tokenDueno = '';
  let tokenInquilino = '';
  let tokenAjeno = '';
  let duenoId = '';
  let inquilinoId = '';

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
   * Crea un bien del dueño y una reserva del inquilino. Por defecto está
   * FINALIZADA desde hace `diasDesdeFinalizacion` días.
   */
  const crearReserva = async ({
    estado = 'FINALIZADA',
    diasDesdeFinalizacion = 2,
  }: { estado?: EstadoReserva; diasDesdeFinalizacion?: number } = {}) => {
    const bien = await prisma.bien.create({
      data: {
        arrendadorId: duenoId,
        tipo: 'PROPIEDAD',
        categoria: 'Casa',
        titulo: `Bien resena ${sufijo}`,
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
        arrendatarioId: inquilinoId,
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

  const cuerpoValido = {
    bien: { puntuacion: 5, comentario: 'Todo en orden.' },
    arrendador: { puntuacion: 4, comentario: 'Muy puntual.' },
  };

  const calificar = (
    reservaId: string,
    cuerpo: Record<string, unknown> = cuerpoValido,
    token: string | null = tokenInquilino,
  ) => {
    const peticion = request(app.getHttpServer()).post(
      `/api/v1/reservas/${reservaId}/resenas`,
    );
    if (token) peticion.set('Authorization', `Bearer ${token}`);
    return peticion.send(cuerpo);
  };

  const resenasDe = (reservaId: string) =>
    prisma.resena.findMany({ where: { reservaId }, orderBy: { tipo: 'asc' } });

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);

    ({ token: tokenDueno, id: duenoId } = await registrarse(dueno));
    ({ token: tokenInquilino, id: inquilinoId } = await registrarse(inquilino));
    ({ token: tokenAjeno } = await registrarse(ajeno));
  });

  afterAll(async () => {
    // Si beforeAll falló a medias, `prisma` y los ids pueden no existir.
    try {
      if (prisma && duenoId) {
        const deLosBienes = { bien: { arrendadorId: duenoId } };
        await prisma.resena.deleteMany({ where: { reserva: deLosBienes } });
        await prisma.reserva.deleteMany({ where: deLosBienes });
        await prisma.bien.deleteMany({ where: { arrendadorId: duenoId } });
      }
      if (prisma) {
        await prisma.usuario.deleteMany({
          where: {
            email: { in: [dueno.email, inquilino.email, ajeno.email] },
          },
        });
      }
    } finally {
      await app?.close();
    }
  });

  describe('registro válido', () => {
    it('responde 201 y guarda las dos reseñas con el arrendatario como autor', async () => {
      const reservaId = await crearReserva();
      const antes = Date.now();

      const res = await calificar(reservaId).expect(201);

      expect(Date.now() - antes).toBeLessThan(2000);
      expect(res.body).toEqual({
        reservaId,
        resenaBienId: expect.any(String),
        resenaArrendadorId: expect.any(String),
        creadaEn: expect.any(String),
      });

      const [resenaBien, resenaArrendador] = await resenasDe(reservaId);
      expect(resenaBien).toMatchObject({
        id: res.body.resenaBienId,
        tipo: 'BIEN',
        autorId: inquilinoId,
        puntuacion: 5,
        comentario: 'Todo en orden.',
      });
      expect(resenaArrendador).toMatchObject({
        id: res.body.resenaArrendadorId,
        tipo: 'ARRENDADOR',
        autorId: inquilinoId,
        puntuacion: 4,
        comentario: 'Muy puntual.',
      });
      expect(resenaBien.creadaEn.toISOString()).toBe(res.body.creadaEn);
    });

    it('los comentarios son opcionales', async () => {
      const reservaId = await crearReserva();

      await calificar(reservaId, {
        bien: { puntuacion: 3 },
        arrendador: { puntuacion: 2, comentario: '   ' },
      }).expect(201);

      const resenas = await resenasDe(reservaId);
      expect(resenas.map((r) => r.comentario)).toEqual([null, null]);
    });

    it('el día 14 desde la finalización todavía se puede calificar', async () => {
      const reservaId = await crearReserva({ diasDesdeFinalizacion: 14 });

      await calificar(reservaId).expect(201);
    });
  });

  describe('reglas de la reserva', () => {
    it('422 el día 15 desde la finalización, sin guardar nada', async () => {
      const reservaId = await crearReserva({ diasDesdeFinalizacion: 15 });

      const res = await calificar(reservaId).expect(422);

      expect(res.body.message).toBe(
        'El plazo de 14 días para calificar esta reserva ya venció.',
      );
      expect(await resenasDe(reservaId)).toEqual([]);
    });

    it.each(['CONFIRMADA', 'EN_CURSO', 'CANCELADA'] as const)(
      '422 si la reserva está %s, sin guardar nada',
      async (estado) => {
        const reservaId = await crearReserva({ estado });

        const res = await calificar(reservaId).expect(422);

        expect(res.body.message).toBe(
          'Solo se puede calificar una reserva finalizada.',
        );
        expect(await resenasDe(reservaId)).toEqual([]);
      },
    );

    it('409 si la reserva ya fue calificada, sin cambiar las reseñas', async () => {
      const reservaId = await crearReserva();
      await calificar(reservaId).expect(201);

      const res = await calificar(reservaId, {
        bien: { puntuacion: 1 },
        arrendador: { puntuacion: 1 },
      }).expect(409);

      expect(res.body.message).toBe('Esta reserva ya fue calificada.');
      const resenas = await resenasDe(reservaId);
      expect(resenas.map((r) => r.puntuacion)).toEqual([5, 4]);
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
      expect(await resenasDe(reservaId)).toHaveLength(2);
    });

    it('si falla la segunda reseña no queda ninguna guardada', async () => {
      const reservaId = await crearReserva();
      const repository = app.get(ResenaRepository);

      // Un comentario de 501 caracteres pasa por alto el DTO y la base lo
      // rechaza (VARCHAR(500)) al insertar la reseña del arrendador.
      await expect(
        repository.registrarResenasDeReserva({
          reservaId,
          arrendatarioId: inquilinoId,
          bien: { puntuacion: 5 },
          arrendador: { puntuacion: 4, comentario: 'a'.repeat(501) },
          ahora: new Date(),
        }),
      ).rejects.toThrow();

      expect(await resenasDe(reservaId)).toEqual([]);
    });
  });

  describe('permisos', () => {
    it('404 si la reserva es de otro arrendatario, sin guardar nada', async () => {
      const reservaId = await crearReserva();

      const res = await calificar(reservaId, cuerpoValido, tokenAjeno).expect(
        404,
      );

      expect(res.body.message).toBe('La reserva no existe.');
      expect(await resenasDe(reservaId)).toEqual([]);
    });

    it('404 si la reserva no existe', async () => {
      await calificar('00000000-0000-4000-8000-0000000000ff').expect(404);
    });

    it('403 para un arrendador', async () => {
      const reservaId = await crearReserva();
      await calificar(reservaId, cuerpoValido, tokenDueno).expect(403);
    });

    it('401 sin token', async () => {
      const reservaId = await crearReserva();
      await calificar(reservaId, cuerpoValido, null).expect(401);
    });
  });

  describe('validación', () => {
    it.each([
      ['una puntuación de 0', { ...cuerpoValido, bien: { puntuacion: 0 } }],
      [
        'una puntuación de 6',
        { ...cuerpoValido, arrendador: { puntuacion: 6 } },
      ],
      [
        'una puntuación decimal',
        { ...cuerpoValido, bien: { puntuacion: 4.5 } },
      ],
      [
        'un comentario de 501 caracteres',
        {
          ...cuerpoValido,
          bien: { puntuacion: 4, comentario: 'a'.repeat(501) },
        },
      ],
      ['sin la reseña del arrendador', { bien: { puntuacion: 4 } }],
      [
        'el autor',
        { ...cuerpoValido, autorId: '00000000-0000-4000-8000-000000000001' },
      ],
    ])('400 si el cuerpo trae %s', async (_caso, cuerpo) => {
      const reservaId = await crearReserva();

      await calificar(reservaId, cuerpo).expect(400);

      expect(await resenasDe(reservaId)).toEqual([]);
    });

    it('400 si el id no es un UUID', async () => {
      await calificar('no-es-uuid').expect(400);
    });
  });
});
