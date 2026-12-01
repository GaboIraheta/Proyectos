import { Logger, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ConversacionRepository } from '@Conversaciones/repositories';
import { NotificacionesService } from '@Notificaciones/services';
import { PrismaService } from '@Prisma/services';
import { crearApp } from './helpers/crear-app.js';

/**
 * Conversaciones previas y mensajes (H13, BE-13.1) contra la base real
 * (DATABASE_URL).
 *
 * Los usuarios se registran por la API para tener tokens reales; los bienes se
 * crean directo en la base. Todo lleva un sufijo único y se borra al final.
 */
describe('Conversaciones y mensajes (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const sufijo = Date.now().toString(36);
  const password = 'Str0ngPass';
  const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  const LONGITUD_INVALIDA =
    'El mensaje debe contener entre 1 y 1000 caracteres';

  const usuario = (prefijo: string, rol: string) => ({
    nombreUsuario: `${prefijo}_${sufijo}`,
    email: `${prefijo}_${sufijo}@example.com`,
    password,
    rol,
  });
  const dueno = usuario('conv_dueno', 'ARRENDADOR');
  const inquilino = usuario('conv_inq', 'ARRENDATARIO');
  const ajeno = usuario('conv_ajeno', 'ARRENDATARIO');
  const concurrente = usuario('conv_conc', 'ARRENDATARIO');
  const duenoInactivo = usuario('conv_dinac', 'ARRENDADOR');
  const emails = [dueno, inquilino, ajeno, concurrente, duenoInactivo].map(
    (u) => u.email,
  );

  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};

  let bienActivo = '';
  let bienParaConcurrencia = '';
  let bienInactivo = '';
  let bienDeDuenoInactivo = '';
  let bienQueSeDesactiva = '';
  let conversacionId = '';

  const servidor = () => app.getHttpServer();

  const registrarse = async (datos: ReturnType<typeof usuario>) => {
    await request(servidor()).post('/api/v1/users').send(datos).expect(201);
    const login = await request(servidor())
      .post('/api/v1/auth/login')
      .send({ email: datos.email, password: datos.password })
      .expect(200);
    tokens[datos.nombreUsuario] = login.body.accessToken as string;
    ids[datos.nombreUsuario] = login.body.user.id as string;
  };

  const token = (datos: ReturnType<typeof usuario>) =>
    `Bearer ${tokens[datos.nombreUsuario]}`;
  const id = (datos: ReturnType<typeof usuario>) => ids[datos.nombreUsuario]!;

  const crearBien = async (
    arrendadorId: string,
    titulo: string,
    estado: 'ACTIVA' | 'INACTIVA' = 'ACTIVA',
  ) =>
    (
      await prisma.bien.create({
        data: {
          arrendadorId,
          tipo: 'PROPIEDAD',
          categoria: 'Casa',
          titulo: `${titulo} ${sufijo}`,
          descripcion: 'Bien de prueba e2e',
          precio: 30,
          unidadCobro: 'DIA',
          departamento: 'San Salvador',
          municipio: 'San Salvador',
          estado,
        },
      })
    ).id;

  const abrir = (bienId: string, autorizacion?: string) => {
    const peticion = request(servidor()).post(
      `/api/v1/bienes/${bienId}/conversacion`,
    );
    return autorizacion
      ? peticion.set('Authorization', autorizacion)
      : peticion;
  };

  const enviar = (
    conversacion: string,
    autorizacion: string,
    cuerpo: Record<string, unknown>,
  ) =>
    request(servidor())
      .post(`/api/v1/conversaciones/${conversacion}/mensajes`)
      .set('Authorization', autorizacion)
      .send(cuerpo);

  const historial = (conversacion: string, autorizacion: string, query = '') =>
    request(servidor())
      .get(`/api/v1/conversaciones/${conversacion}/mensajes${query}`)
      .set('Authorization', autorizacion);

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);

    for (const datos of [dueno, inquilino, ajeno, concurrente, duenoInactivo]) {
      await registrarse(datos);
    }

    bienActivo = await crearBien(id(dueno), 'Activo');
    bienParaConcurrencia = await crearBien(id(dueno), 'Concurrencia');
    bienInactivo = await crearBien(id(dueno), 'Inactivo', 'INACTIVA');
    bienQueSeDesactiva = await crearBien(id(dueno), 'Se desactiva');
    bienDeDuenoInactivo = await crearBien(id(duenoInactivo), 'Dueño inactivo');
    await prisma.usuario.update({
      where: { id: id(duenoInactivo) },
      data: { isActive: false },
    });
  });

  afterAll(async () => {
    // Si beforeAll falló a medias, `prisma` y los ids pueden no existir.
    try {
      if (prisma) {
        const usuarios = { email: { in: emails } };
        const conversaciones = {
          OR: [{ arrendador: usuarios }, { arrendatario: usuarios }],
        };
        await prisma.mensaje.deleteMany({
          where: { conversacion: conversaciones },
        });
        await prisma.conversacion.deleteMany({ where: conversaciones });
        await prisma.notificacion.deleteMany({
          where: { destinatario: usuarios },
        });
        // Las conversaciones ya no apuntan a las reservas: se pueden borrar
        // antes que los bienes, que las reservas referencian.
        await prisma.reserva.deleteMany({ where: { arrendatario: usuarios } });
        await prisma.bien.deleteMany({ where: { arrendador: usuarios } });
        await prisma.usuario.deleteMany({ where: usuarios });
      }
    } finally {
      await app?.close();
    }
  });

  describe('POST /bienes/:bienId/conversacion', () => {
    it('crea la conversación con 201 y los dos participantes', async () => {
      const res = await abrir(bienActivo, token(inquilino)).expect(201);

      expect(res.body).toEqual({
        id: expect.any(String),
        bienId: bienActivo,
        arrendador: { id: id(dueno), nombreUsuario: dueno.nombreUsuario },
        arrendatario: {
          id: id(inquilino),
          nombreUsuario: inquilino.nombreUsuario,
        },
        creadaEn: expect.stringMatching(ISO_8601),
      });
      conversacionId = res.body.id as string;
    });

    it('la segunda vez recupera la misma con 200 y no crea otra', async () => {
      const res = await abrir(bienActivo, token(inquilino)).expect(200);

      expect(res.body.id).toBe(conversacionId);
      expect(
        await prisma.conversacion.count({
          where: { bienId: bienActivo, arrendatarioId: id(inquilino) },
        }),
      ).toBe(1);
    });

    it('con peticiones simultáneas queda una sola conversación', async () => {
      const respuestas = await Promise.all(
        Array.from({ length: 8 }, () =>
          abrir(bienParaConcurrencia, token(concurrente)),
        ),
      );
      const codigos = respuestas.map((res) => res.status);

      expect(codigos.filter((codigo) => codigo === 201)).toHaveLength(1);
      expect(codigos.filter((codigo) => codigo === 200)).toHaveLength(7);
      expect(new Set(respuestas.map((res) => res.body.id)).size).toBe(1);
      expect(
        await prisma.conversacion.count({
          where: {
            bienId: bienParaConcurrencia,
            arrendatarioId: id(concurrente),
          },
        }),
      ).toBe(1);
    });

    it('el índice único parcial rechaza el duplicado y se reporta como duplicada', async () => {
      // Sin pasar por la búsqueda previa: el segundo insert choca siempre con
      // Conversaciones_previa_unica_idx, que es lo que pasa bajo concurrencia.
      const repository = app.get(ConversacionRepository);
      const datos = {
        bienId: bienActivo,
        arrendadorId: id(dueno),
        arrendatarioId: id(inquilino),
      };

      await expect(repository.crearPrevia(datos)).resolves.toEqual({
        duplicada: true,
      });
    });

    it('responde 401 sin token', async () => {
      await abrir(bienActivo).expect(401);
    });

    it('responde 403 a un arrendador', async () => {
      await abrir(bienActivo, token(dueno)).expect(403);
    });

    it('responde 400 si el bienId no es un UUID', async () => {
      await abrir('no-es-uuid', token(inquilino)).expect(400);
    });

    it('responde 404 si la publicación no existe', async () => {
      const res = await abrir(
        '00000000-0000-4000-8000-000000000000',
        token(inquilino),
      ).expect(404);

      expect(res.body.message).toBe('La publicación no existe.');
    });

    it('responde 404 si el arrendador de la publicación está desactivado', async () => {
      await abrir(bienDeDuenoInactivo, token(inquilino)).expect(404);
    });

    it('responde 422 si la publicación no está ACTIVA', async () => {
      const res = await abrir(bienInactivo, token(inquilino)).expect(422);

      expect(res.body.message).toBe('La publicación no está ACTIVA.');
      expect(
        await prisma.conversacion.count({ where: { bienId: bienInactivo } }),
      ).toBe(0);
    });
  });

  describe('POST /conversaciones/:id/mensajes', () => {
    it('registra el mensaje del arrendatario con su autoría y fecha', async () => {
      const res = await enviar(conversacionId, token(inquilino), {
        contenido: '¿Está disponible el 20 de diciembre?',
      }).expect(201);

      expect(res.body).toEqual({
        id: expect.any(String),
        conversacionId,
        remitente: {
          id: id(inquilino),
          nombreUsuario: inquilino.nombreUsuario,
        },
        contenido: '¿Está disponible el 20 de diciembre?',
        creadoEn: expect.stringMatching(ISO_8601),
      });
    });

    it('el arrendador también puede responder', async () => {
      const res = await enviar(conversacionId, token(dueno), {
        contenido: 'Sí, está libre.',
      }).expect(201);

      expect(res.body.remitente.id).toBe(id(dueno));
    });

    it('conserva el texto original, con sus espacios y saltos de línea', async () => {
      const res = await enviar(conversacionId, token(inquilino), {
        contenido: '  Gracias.\nLo reservo.  ',
      }).expect(201);

      expect(res.body.contenido).toBe('  Gracias.\nLo reservo.  ');
    });

    it('acepta 1000 caracteres, también si son emojis', async () => {
      await enviar(conversacionId, token(inquilino), {
        contenido: 'a'.repeat(1000),
      }).expect(201);
      await enviar(conversacionId, token(inquilino), {
        contenido: '😀'.repeat(1000),
      }).expect(201);
    });

    it.each([
      ['vacío', ''],
      ['de solo espacios', '   '],
      ['de más de 1000 caracteres', 'a'.repeat(1001)],
    ])('rechaza un mensaje %s con 400', async (_, contenido) => {
      const res = await enviar(conversacionId, token(inquilino), {
        contenido,
      }).expect(400);

      expect(res.body.message).toContain(LONGITUD_INVALIDA);
    });

    it('no acepta un remitente en el cuerpo: sale del token', async () => {
      await enviar(conversacionId, token(inquilino), {
        contenido: 'Hola',
        remitenteId: id(dueno),
      }).expect(400);
    });

    it('responde 403 a quien no participa y no guarda nada', async () => {
      const antes = await prisma.mensaje.count({ where: { conversacionId } });

      const res = await enviar(conversacionId, token(ajeno), {
        contenido: 'Hola',
      }).expect(403);

      expect(res.body.message).toBe('No participas en esta conversación.');
      expect(await prisma.mensaje.count({ where: { conversacionId } })).toBe(
        antes,
      );
    });

    it('responde 404 si la conversación no existe', async () => {
      await enviar('00000000-0000-4000-8000-000000000000', token(inquilino), {
        contenido: 'Hola',
      }).expect(404);
    });

    it('responde 400 si el id no es un UUID', async () => {
      await enviar('no-es-uuid', token(inquilino), {
        contenido: 'Hola',
      }).expect(400);
    });

    it('responde 401 sin token', async () => {
      await request(servidor())
        .post(`/api/v1/conversaciones/${conversacionId}/mensajes`)
        .send({ contenido: 'Hola' })
        .expect(401);
    });
  });

  describe('aviso al otro participante (Módulo 8)', () => {
    /** Mensajes de un remitente en la conversación, del más antiguo al más nuevo. */
    const mensajesDe = (remitenteId: string, conversacion = conversacionId) =>
      prisma.mensaje.findMany({
        where: { conversacionId: conversacion, remitenteId },
        orderBy: [{ creadoEn: 'asc' }, { id: 'asc' }],
      });

    /** Avisos de un destinatario cuya referencia es uno de esos mensajes. */
    const avisosDeMensajes = (destinatarioId: string, mensajeIds: string[]) =>
      prisma.notificacion.findMany({
        where: {
          destinatarioId,
          tipoReferencia: 'MENSAJE',
          referenciaId: { in: mensajeIds },
        },
      });

    const avisosDeMensajeria = (destinatarioId: string) =>
      prisma.notificacion.count({
        where: { destinatarioId, moduloOrigen: 'MENSAJERIA' },
      });

    it('cada mensaje del arrendatario genera un aviso del arrendador con ese mensaje como referencia', async () => {
      const mensajes = await mensajesDe(id(inquilino));
      const avisos = await avisosDeMensajes(
        id(dueno),
        mensajes.map((m) => m.id),
      );

      expect(mensajes.length).toBeGreaterThan(1);
      expect(avisos).toHaveLength(mensajes.length);
      for (const mensaje of mensajes) {
        expect(
          avisos.find((aviso) => aviso.referenciaId === mensaje.id),
        ).toMatchObject({
          titulo: 'Nuevo mensaje',
          moduloOrigen: 'MENSAJERIA',
          tipoReferencia: 'MENSAJE',
          estado: 'NO_LEIDA',
        });
      }
      const primero = avisos.find(
        (aviso) => aviso.referenciaId === mensajes[0]!.id,
      );
      expect(primero!.mensaje).toBe(
        `${inquilino.nombreUsuario}: ¿Está disponible el 20 de diciembre?`,
      );
    });

    it('la respuesta del arrendador avisa al arrendatario', async () => {
      const [respuesta] = await mensajesDe(id(dueno));
      const avisos = await avisosDeMensajes(id(inquilino), [respuesta!.id]);

      expect(avisos).toHaveLength(1);
      expect(avisos[0]!.mensaje).toBe(
        `${dueno.nombreUsuario}: Sí, está libre.`,
      );
    });

    it('dos mensajes diferentes producen dos avisos diferentes', async () => {
      const antes = await avisosDeMensajeria(id(dueno));

      const primero = await enviar(conversacionId, token(inquilino), {
        contenido: 'Primer mensaje nuevo',
      }).expect(201);
      const segundo = await enviar(conversacionId, token(inquilino), {
        contenido: 'Segundo mensaje nuevo',
      }).expect(201);

      expect(await avisosDeMensajeria(id(dueno))).toBe(antes + 2);
      const avisos = await avisosDeMensajes(id(dueno), [
        primero.body.id as string,
        segundo.body.id as string,
      ]);
      expect(avisos.map((aviso) => aviso.mensaje).sort()).toEqual(
        [
          `${inquilino.nombreUsuario}: Primer mensaje nuevo`,
          `${inquilino.nombreUsuario}: Segundo mensaje nuevo`,
        ].sort(),
      );
    });

    it('reintentar el aviso del mismo mensaje no lo duplica: el Módulo 8 deduplica por evento', async () => {
      const [mensaje] = await mensajesDe(id(inquilino));
      const [existente] = await avisosDeMensajes(id(dueno), [mensaje!.id]);

      const reintento = await app
        .get(NotificacionesService)
        .crear(id(dueno), 'Nuevo mensaje', 'reintento', 'MENSAJERIA', {
          tipoReferencia: 'MENSAJE',
          referenciaId: mensaje!.id,
        });

      expect(reintento).toEqual({
        creada: false,
        notificacionId: existente!.id,
      });
      expect(await avisosDeMensajes(id(dueno), [mensaje!.id])).toHaveLength(1);
    });

    it('nadie recibe avisos de sus propios mensajes', async () => {
      const propios = await mensajesDe(id(inquilino));

      expect(
        await avisosDeMensajes(
          id(inquilino),
          propios.map((m) => m.id),
        ),
      ).toHaveLength(0);
    });

    it('el texto del aviso de un mensaje de 1000 caracteres no supera 300', async () => {
      const abierta = await abrir(bienParaConcurrencia, token(concurrente));
      const enviado = await enviar(
        abierta.body.id as string,
        token(concurrente),
        {
          contenido: 'b'.repeat(1000),
        },
      ).expect(201);

      const [aviso] = await avisosDeMensajes(id(dueno), [
        enviado.body.id as string,
      ]);
      expect(aviso!.mensaje.length).toBeLessThanOrEqual(300);
      expect(
        aviso!.mensaje.startsWith(`${concurrente.nombreUsuario}: bbb`),
      ).toBe(true);
      expect(aviso!.mensaje.endsWith('…')).toBe(true);
    });

    it('si el aviso falla, el mensaje igual queda guardado y responde 201', async () => {
      const notificaciones = app.get(NotificacionesService);
      const espia = vi
        .spyOn(notificaciones, 'crear')
        .mockRejectedValueOnce(new Error('servicio de avisos caído'));
      // El error se registra con el logger: se silencia en esta prueba.
      const log = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      try {
        const res = await enviar(conversacionId, token(inquilino), {
          contenido: 'Mensaje con el aviso caído',
        }).expect(201);

        expect(espia).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledTimes(1);
        expect(
          await prisma.mensaje.findUnique({ where: { id: res.body.id } }),
        ).toMatchObject({ contenido: 'Mensaje con el aviso caído' });
        // El aviso de ese mensaje no llegó a crearse, pero el mensaje quedó.
        expect(
          await avisosDeMensajes(id(dueno), [res.body.id as string]),
        ).toHaveLength(0);
      } finally {
        espia.mockRestore();
        log.mockRestore();
      }
    });

    it('un mensaje rechazado no genera avisos', async () => {
      const antesDueno = await avisosDeMensajeria(id(dueno));
      const antesInquilino = await avisosDeMensajeria(id(inquilino));

      await enviar(conversacionId, token(ajeno), { contenido: 'Hola' }).expect(
        403,
      );
      await enviar(conversacionId, token(inquilino), { contenido: '' }).expect(
        400,
      );

      expect(await avisosDeMensajeria(id(dueno))).toBe(antesDueno);
      expect(await avisosDeMensajeria(id(inquilino))).toBe(antesInquilino);
    });
  });

  describe('GET /conversaciones/:id/mensajes', () => {
    it('devuelve el historial en orden cronológico por defecto', async () => {
      const res = await historial(conversacionId, token(dueno)).expect(200);

      expect(res.body.conversacionId).toBe(conversacionId);
      expect(res.body.orden).toBe('asc');
      const mensajes = res.body.mensajes as {
        contenido: string;
        creadoEn: string;
        remitente: { id: string; nombreUsuario: string };
      }[];
      expect(mensajes.length).toBeGreaterThanOrEqual(4);
      expect(mensajes[0]!.contenido).toBe(
        '¿Está disponible el 20 de diciembre?',
      );
      expect(mensajes[1]!.remitente).toEqual({
        id: id(dueno),
        nombreUsuario: dueno.nombreUsuario,
      });
      for (const mensaje of mensajes) {
        expect(mensaje.creadoEn).toMatch(ISO_8601);
        expect(Object.keys(mensaje.remitente).sort()).toEqual([
          'id',
          'nombreUsuario',
        ]);
      }
      const fechas = mensajes.map((mensaje) => mensaje.creadoEn);
      expect([...fechas].sort()).toEqual(fechas);
    });

    it('con orden=desc devuelve el mismo historial al revés', async () => {
      const asc = await historial(conversacionId, token(inquilino)).expect(200);
      const desc = await historial(
        conversacionId,
        token(inquilino),
        '?orden=desc',
      ).expect(200);

      expect(desc.body.orden).toBe('desc');
      expect(desc.body.mensajes).toEqual([...asc.body.mensajes].reverse());
    });

    it('no expone el email ni datos internos de los participantes', async () => {
      const res = await historial(conversacionId, token(dueno)).expect(200);
      const cuerpo = JSON.stringify(res.body);

      expect(cuerpo).not.toContain(dueno.email);
      expect(cuerpo).not.toContain(inquilino.email);
      expect(cuerpo).not.toContain('passwordHash');
    });

    it('responde 403 a quien no participa sin revelar el historial', async () => {
      const res = await historial(conversacionId, token(ajeno)).expect(403);

      expect(res.body).toEqual({
        message: 'No participas en esta conversación.',
        error: 'Forbidden',
        statusCode: 403,
      });
    });

    it('responde 404 si la conversación no existe', async () => {
      await historial(
        '00000000-0000-4000-8000-000000000000',
        token(inquilino),
      ).expect(404);
    });

    it('responde 400 con un orden inválido', async () => {
      await historial(conversacionId, token(inquilino), '?orden=fecha').expect(
        400,
      );
    });

    it('responde 401 sin token', async () => {
      await request(servidor())
        .get(`/api/v1/conversaciones/${conversacionId}/mensajes`)
        .expect(401);
    });
  });

  describe('publicación que pasa a INACTIVA', () => {
    it('la conversación existente sigue permitiendo leer y escribir', async () => {
      const abierta = await abrir(bienQueSeDesactiva, token(inquilino)).expect(
        201,
      );
      await prisma.bien.update({
        where: { id: bienQueSeDesactiva },
        data: { estado: 'INACTIVA' },
      });

      await enviar(abierta.body.id as string, token(inquilino), {
        contenido: 'Hola de nuevo',
      }).expect(201);
      const res = await historial(
        abierta.body.id as string,
        token(dueno),
      ).expect(200);
      expect(res.body.mensajes).toHaveLength(1);

      // Pero ya no se puede abrir una conversación nueva sobre ella.
      await abrir(bienQueSeDesactiva, token(ajeno)).expect(422);
    });
  });

  describe('conversación de una reserva por las rutas de H13', () => {
    // Una conversación de coordinación (con reserva) creada directo en la base:
    // el trigger exige que bien y participantes coincidan con la reserva.
    let bienConReserva = '';
    let conversacionDeReserva = '';

    const noExiste = {
      message: 'La conversación no existe.',
      error: 'Not Found',
      statusCode: 404,
    };

    beforeAll(async () => {
      bienConReserva = await crearBien(id(dueno), 'Con reserva');
      const reserva = await prisma.reserva.create({
        data: {
          bienId: bienConReserva,
          arrendatarioId: id(inquilino),
          fechaInicio: new Date(Date.UTC(2026, 11, 1)),
          fechaFin: new Date(Date.UTC(2026, 11, 3)),
          estado: 'CONFIRMADA',
        },
      });
      conversacionDeReserva = (
        await prisma.conversacion.create({
          data: {
            bienId: bienConReserva,
            reservaId: reserva.id,
            arrendadorId: id(dueno),
            arrendatarioId: id(inquilino),
          },
        })
      ).id;
    });

    const mensajesDeLaReserva = () =>
      prisma.mensaje.count({
        where: { conversacionId: conversacionDeReserva },
      });
    /** Avisos de mensajería de los dos participantes de la reserva. */
    const avisosDeMensajeria = () =>
      prisma.notificacion.count({
        where: {
          destinatarioId: { in: [id(dueno), id(inquilino)] },
          moduloOrigen: 'MENSAJERIA',
        },
      });

    it('POST de un participante responde 404 y no guarda mensaje ni aviso', async () => {
      const avisosAntes = await avisosDeMensajeria();

      const res = await enviar(conversacionDeReserva, token(inquilino), {
        contenido: 'Intento por la ruta de H13',
      }).expect(404);

      expect(res.body).toEqual(noExiste);
      expect(await mensajesDeLaReserva()).toBe(0);
      expect(await avisosDeMensajeria()).toBe(avisosAntes);
    });

    it('GET del historial de un participante responde 404 sin datos', async () => {
      const res = await historial(conversacionDeReserva, token(dueno)).expect(
        404,
      );

      expect(res.body).toEqual(noExiste);
    });

    it('un usuario ajeno también recibe 404 en POST y GET', async () => {
      const avisosAntes = await avisosDeMensajeria();

      await enviar(conversacionDeReserva, token(ajeno), {
        contenido: 'Hola',
      }).expect(404);
      const res = await historial(conversacionDeReserva, token(ajeno)).expect(
        404,
      );

      expect(res.body).toEqual(noExiste);
      expect(await mensajesDeLaReserva()).toBe(0);
      expect(await avisosDeMensajeria()).toBe(avisosAntes);
    });

    it('convive con la conversación previa del mismo bien y arrendatario, que sigue funcionando', async () => {
      const previa = await abrir(bienConReserva, token(inquilino)).expect(201);
      expect(previa.body.id).not.toBe(conversacionDeReserva);
      expect(
        await prisma.conversacion.count({
          where: { bienId: bienConReserva, arrendatarioId: id(inquilino) },
        }),
      ).toBe(2);

      // La segunda apertura recupera la previa, no la de la reserva.
      const otraVez = await abrir(bienConReserva, token(inquilino)).expect(200);
      expect(otraVez.body.id).toBe(previa.body.id);

      // La previa mantiene mensajes, historial, permisos y avisos.
      const consulta = await enviar(
        previa.body.id as string,
        token(inquilino),
        {
          contenido: 'Consulta previa',
        },
      ).expect(201);
      const res = await historial(
        previa.body.id as string,
        token(dueno),
      ).expect(200);
      expect(res.body.mensajes).toHaveLength(1);
      await historial(previa.body.id as string, token(ajeno)).expect(403);
      expect(
        await prisma.notificacion.count({
          where: {
            destinatarioId: id(dueno),
            tipoReferencia: 'MENSAJE',
            referenciaId: consulta.body.id as string,
          },
        }),
      ).toBe(1);
      expect(await mensajesDeLaReserva()).toBe(0);
    });
  });
});
