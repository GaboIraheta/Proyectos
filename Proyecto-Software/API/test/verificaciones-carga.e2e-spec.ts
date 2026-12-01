import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '@Prisma/services';
import { MAX_DOCUMENTO_BYTES } from '@Verificaciones/constants';
import { SolicitudVerificacionRepository } from '@Verificaciones/repositories';
import { crearApp } from './helpers/crear-app.js';

/**
 * Carga del documento de identidad (H17, BE-17.1) sobre
 * `POST /verificaciones`, contra la base real (DATABASE_URL).
 *
 * Crea un arrendatario, un arrendador y un tercer usuario con sufijo único.
 * Antes de cada prueba borra sus solicitudes (el documento se borra en
 * cascada), así que cada caso parte limpio sin tocar el resto de la base. Los
 * documentos son bytes sintéticos con la firma de cada formato: ninguno es un
 * documento de identidad real.
 */
describe('POST /verificaciones (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const sufijo = Date.now().toString(36);
  const password = 'Str0ngPass';
  const nuevoUsuario = (prefijo: string, rol: string) => ({
    nombreUsuario: `${prefijo}_${sufijo}`,
    email: `${prefijo}_${sufijo}@example.com`,
    password,
    rol,
  });
  const arrendatario = nuevoUsuario('verif_ten', 'ARRENDATARIO');
  const arrendador = nuevoUsuario('verif_arr', 'ARRENDADOR');
  const tercero = nuevoUsuario('verif_otro', 'ARRENDATARIO');

  let tokenArrendatario = '';
  let tokenArrendador = '';
  let arrendatarioId = '';
  let arrendadorId = '';
  let terceroId = '';

  // Contenido sintético con la firma real de cada formato.
  const jpg = (bytes = 1024) =>
    Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.alloc(bytes - 4, 0x11),
    ]);
  const png = () =>
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(512, 0x22),
    ]);
  const pdf = () => Buffer.from('%PDF-1.7\n% documento de prueba\n%%EOF\n');
  const gif = () => Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(64)]);

  interface Carga {
    contenido?: Buffer;
    nombre?: string;
    tipo?: string;
    campo?: string;
    token?: string | null;
    /** Ruta tal como la mandaría un navegador viejo: el servidor debe quitarla. */
    ruta?: string;
    campos?: Record<string, string>;
  }

  /** Envía el formulario de carga con un solo archivo. */
  const cargar = ({
    contenido = jpg(),
    nombre = 'dui.jpg',
    tipo = 'image/jpeg',
    campo = 'documento',
    token = tokenArrendatario,
    ruta,
    campos = {},
  }: Carga = {}) => {
    const peticion = request(app.getHttpServer()).post(
      '/api/v1/verificaciones',
    );
    if (token) peticion.set('Authorization', `Bearer ${token}`);
    for (const [clave, valor] of Object.entries(campos)) {
      peticion.field(clave, valor);
    }
    // `filename` pasa por path.basename en el cliente antes de enviarse; para
    // mandar una ruta se usa `filepath`, que form-data envía tal cual (con `/`).
    // Los tipos de supertest no declaran `filepath`, pero form-data lo acepta.
    const opciones = (
      ruta
        ? { filepath: ruta, contentType: tipo }
        : { filename: nombre, contentType: tipo }
    ) as { filename?: string; contentType?: string };
    return peticion.attach(campo, contenido, opciones);
  };

  const usuarios = () =>
    [arrendatarioId, arrendadorId, terceroId].filter(Boolean);

  const solicitudesDe = (usuarioId: string) =>
    prisma.solicitudVerificacion.findMany({
      where: { usuarioId },
      orderBy: { creadaEn: 'asc' },
      include: { documento: true },
    });

  /** Solicitudes y documentos de los usuarios de la prueba. */
  const contar = async () => ({
    solicitudes: await prisma.solicitudVerificacion.count({
      where: { usuarioId: { in: usuarios() } },
    }),
    documentos: await prisma.documentoVerificacion.count({
      where: { solicitud: { usuarioId: { in: usuarios() } } },
    }),
    sinDocumento: await prisma.solicitudVerificacion.count({
      where: { usuarioId: { in: usuarios() }, documento: { is: null } },
    }),
  });

  const registrarEIniciarSesion = async (usuario: typeof arrendatario) => {
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(usuario)
      .expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: usuario.email, password: usuario.password })
      .expect(200);
    return {
      token: login.body.accessToken as string,
      id: login.body.user.id as string,
    };
  };

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);

    ({ token: tokenArrendatario, id: arrendatarioId } =
      await registrarEIniciarSesion(arrendatario));
    ({ token: tokenArrendador, id: arrendadorId } =
      await registrarEIniciarSesion(arrendador));
    ({ id: terceroId } = await registrarEIniciarSesion(tercero));
  });

  beforeEach(async () => {
    await prisma.solicitudVerificacion.deleteMany({
      where: { usuarioId: { in: usuarios() } },
    });
  });

  afterAll(async () => {
    // Las solicitudes van primero: la FK a Usuarios es RESTRICT.
    try {
      if (prisma) {
        if (usuarios().length > 0) {
          await prisma.solicitudVerificacion.deleteMany({
            where: { usuarioId: { in: usuarios() } },
          });
        }
        await prisma.usuario.deleteMany({
          where: {
            email: {
              in: [arrendatario.email, arrendador.email, tercero.email],
            },
          },
        });
      }
    } finally {
      await app?.close();
    }
  });

  describe('carga válida', () => {
    it('acepta un JPG del arrendatario y responde 201 EN_REVISION', async () => {
      const res = await cargar({ contenido: jpg() }).expect(201);

      expect(res.body).toEqual({
        id: expect.any(String),
        estado: 'EN_REVISION',
        creadaEn: expect.any(String),
      });
      expect(new Date(res.body.creadaEn as string).toString()).not.toBe(
        'Invalid Date',
      );
      const [solicitud] = await solicitudesDe(arrendatarioId);
      expect(solicitud).toMatchObject({
        id: res.body.id,
        estado: 'EN_REVISION',
      });
      expect(solicitud!.documento!.mimeType).toBe('image/jpeg');
    });

    it('acepta un PNG del arrendador', async () => {
      const res = await cargar({
        contenido: png(),
        nombre: 'dui.png',
        tipo: 'image/png',
        token: tokenArrendador,
      }).expect(201);

      const [solicitud] = await solicitudesDe(arrendadorId);
      expect(solicitud!.id).toBe(res.body.id);
      expect(solicitud!.documento!.mimeType).toBe('image/png');
    });

    it('acepta un PDF', async () => {
      await cargar({
        contenido: pdf(),
        nombre: 'dui.pdf',
        tipo: 'application/pdf',
      }).expect(201);

      const [solicitud] = await solicitudesDe(arrendatarioId);
      expect(solicitud!.documento!.mimeType).toBe('application/pdf');
    });

    it('acepta un archivo de exactamente 5 MB', async () => {
      await cargar({ contenido: jpg(MAX_DOCUMENTO_BYTES) }).expect(201);

      const [solicitud] = await solicitudesDe(arrendatarioId);
      expect(solicitud!.documento!.tamanoBytes).toBe(MAX_DOCUMENTO_BYTES);
    });

    it('guarda el contenido y los metadatos del documento', async () => {
      const contenido = pdf();

      const res = await cargar({
        contenido,
        nombre: 'cédula de identidad.pdf',
        tipo: 'application/pdf',
      }).expect(201);

      const [solicitud] = await solicitudesDe(arrendatarioId);
      expect(solicitud).toMatchObject({
        id: res.body.id,
        usuarioId: arrendatarioId,
        estado: 'EN_REVISION',
        motivo: null,
        revisadoEn: null,
      });
      expect(solicitud!.documento).toMatchObject({
        solicitudId: res.body.id,
        nombreArchivo: 'cédula de identidad.pdf',
        mimeType: 'application/pdf',
        tamanoBytes: contenido.length,
      });
      expect(
        Buffer.from(solicitud!.documento!.contenido).equals(contenido),
      ).toBe(true);
    });

    it('guarda el tipo detectado, no el que declara el cliente', async () => {
      await cargar({
        contenido: pdf(),
        nombre: 'dui.png',
        tipo: 'image/png',
      }).expect(201);

      const [solicitud] = await solicitudesDe(arrendatarioId);
      expect(solicitud!.documento!.mimeType).toBe('application/pdf');
      expect(solicitud!.documento!.nombreArchivo).toBe('dui.png');
    });

    it('guarda el nombre original sin la ruta que mande el cliente', async () => {
      await cargar({ ruta: 'C:\\fakepath\\carpeta\\dui.jpg' }).expect(201);

      const [solicitud] = await solicitudesDe(arrendatarioId);
      expect(solicitud!.documento!.nombreArchivo).toBe('dui.jpg');
    });

    it('acepta un nombre de 255 caracteres', async () => {
      const nombre = `${'a'.repeat(251)}.jpg`;

      await cargar({ nombre }).expect(201);

      const [solicitud] = await solicitudesDe(arrendatarioId);
      expect(solicitud!.documento!.nombreArchivo).toBe(nombre);
    });

    it('el usuario sale del token: un usuarioId en el formulario se ignora', async () => {
      await cargar({ campos: { usuarioId: terceroId } }).expect(201);

      expect(await solicitudesDe(arrendatarioId)).toHaveLength(1);
      expect(await solicitudesDe(terceroId)).toHaveLength(0);
    });
  });

  describe('errores de validación', () => {
    it('responde 400 si falta el archivo', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/verificaciones')
        .set('Authorization', `Bearer ${tokenArrendatario}`)
        .field('otro', 'valor')
        .expect(400);

      expect(res.body.message).toEqual([
        'Debes adjuntar el documento en el campo documento.',
      ]);
    });

    it('responde 400 si el cuerpo no es multipart', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/verificaciones')
        .set('Authorization', `Bearer ${tokenArrendatario}`)
        .send({ documento: 'no-es-un-archivo' })
        .expect(400);
    });

    it('responde 400 si el archivo llega en otro campo', async () => {
      const res = await cargar({ campo: 'archivo' }).expect(400);

      expect(res.body.message).toEqual([
        'El campo archivo no admite archivos. Envía el documento en el campo documento.',
      ]);
    });

    it('responde 400 si llegan dos documentos', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/verificaciones')
        .set('Authorization', `Bearer ${tokenArrendatario}`)
        .attach('documento', jpg(), {
          filename: 'a.jpg',
          contentType: 'image/jpeg',
        })
        .attach('documento', jpg(), {
          filename: 'b.jpg',
          contentType: 'image/jpeg',
        })
        .expect(400);

      expect(res.body.message).toEqual(['Solo se puede enviar un documento.']);
    });

    it('responde 413 si el archivo supera 5 MB', async () => {
      const res = await cargar({
        contenido: jpg(MAX_DOCUMENTO_BYTES + 1),
      }).expect(413);

      expect(res.body.message).toBe('El archivo supera 5 MB.');
    });

    it('responde 415 si el archivo está vacío', async () => {
      const res = await cargar({ contenido: Buffer.alloc(0) }).expect(415);

      expect(res.body.message).toBe(
        'El archivo está vacío. Usa JPG, PNG o PDF.',
      );
    });

    it('responde 415 si la firma no es JPG, PNG ni PDF', async () => {
      const res = await cargar({
        contenido: gif(),
        nombre: 'animacion.gif',
        tipo: 'image/gif',
      }).expect(415);

      expect(res.body.message).toBe(
        'Formato no permitido. Usa JPG, PNG o PDF.',
      );
    });

    it('una extensión y un Content-Type falsos no saltan la validación de la firma', async () => {
      await cargar({
        contenido: gif(),
        nombre: 'dui.jpg',
        tipo: 'image/jpeg',
      }).expect(415);
      await cargar({
        contenido: Buffer.from('MZ ejecutable disfrazado'),
        nombre: 'dui.pdf',
        tipo: 'application/pdf',
      }).expect(415);
    });

    it.each(['..', '   ', 'carpeta/'])(
      'responde 400 si el nombre limpio queda vacío (%j)',
      async (nombre) => {
        const res = await cargar(
          nombre.endsWith('/') ? { ruta: nombre } : { nombre },
        ).expect(400);

        expect(res.body.message).toEqual([
          'El nombre del archivo no es válido.',
        ]);
      },
    );

    it('responde 400 si el nombre supera 255 caracteres', async () => {
      const res = await cargar({ nombre: `${'a'.repeat(252)}.jpg` }).expect(
        400,
      );

      expect(res.body.message).toEqual([
        'El nombre del archivo no puede superar 255 caracteres.',
      ]);
    });

    it('ningún error deja registros', async () => {
      await cargar({ contenido: Buffer.alloc(0) }).expect(415);
      await cargar({ contenido: gif() }).expect(415);
      await cargar({ contenido: jpg(MAX_DOCUMENTO_BYTES + 1) }).expect(413);
      await cargar({ nombre: '..' }).expect(400);

      expect(await contar()).toEqual({
        solicitudes: 0,
        documentos: 0,
        sinDocumento: 0,
      });
    });
  });

  describe('autenticación', () => {
    it('responde 401 sin token', async () => {
      await cargar({ token: null }).expect(401);
      expect((await contar()).solicitudes).toBe(0);
    });

    it('responde 401 con un token inválido', async () => {
      await cargar({ token: 'token-invalido' }).expect(401);
    });
  });

  describe('una sola solicitud EN_REVISION por usuario', () => {
    it('responde 409 a una segunda solicitud mientras la primera está EN_REVISION', async () => {
      await cargar().expect(201);

      const res = await cargar({ nombre: 'otra-foto.jpg' }).expect(409);

      expect(res.body.message).toBe('Ya tienes un documento en revisión.');
      expect(await contar()).toEqual({
        solicitudes: 1,
        documentos: 1,
        sinDocumento: 0,
      });
    });

    it('valida el archivo antes de comprobar la solicitud EN_REVISION', async () => {
      await cargar().expect(201);

      await cargar({ contenido: gif() }).expect(415);
      await cargar({ contenido: Buffer.alloc(0) }).expect(415);
      await cargar({ contenido: jpg(MAX_DOCUMENTO_BYTES + 1) }).expect(413);
      await cargar({ nombre: '..' }).expect(400);
    });

    it('la solicitud de otro usuario no bloquea la propia', async () => {
      await cargar({ token: tokenArrendador }).expect(201);

      await cargar().expect(201);
    });

    it('permite una nueva solicitud después de una APROBADA (renovación)', async () => {
      const primera = await cargar().expect(201);
      // Lo que haría la revisión de BE-18.1.
      await prisma.solicitudVerificacion.update({
        where: { id: primera.body.id as string },
        data: { estado: 'APROBADA', revisadoEn: new Date() },
      });

      const segunda = await cargar({ nombre: 'dui-nuevo.jpg' }).expect(201);

      const solicitudes = await solicitudesDe(arrendatarioId);
      expect(solicitudes.map((s) => [s.id, s.estado])).toEqual([
        [primera.body.id, 'APROBADA'],
        [segunda.body.id, 'EN_REVISION'],
      ]);
    });

    it('permite una nueva solicitud después de una RECHAZADA', async () => {
      const primera = await cargar().expect(201);
      await prisma.solicitudVerificacion.update({
        where: { id: primera.body.id as string },
        data: {
          estado: 'RECHAZADA',
          motivo: 'Documento no válido (revisión simulada).',
          revisadoEn: new Date(),
        },
      });

      await cargar({ nombre: 'dui-corregido.jpg' }).expect(201);

      const solicitudes = await solicitudesDe(arrendatarioId);
      expect(solicitudes.map((s) => s.estado)).toEqual([
        'RECHAZADA',
        'EN_REVISION',
      ]);
    });

    it('con envíos simultáneos del mismo usuario solo se crea una solicitud', async () => {
      const respuestas = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          cargar({ contenido: jpg(2048 + i), nombre: `dui-${i}.jpg` }),
        ),
      );

      const codigos = respuestas.map((r) => r.status);
      expect(codigos.filter((c) => c === 201)).toHaveLength(1);
      expect(codigos.filter((c) => c === 409)).toHaveLength(5);

      const solicitudes = await solicitudesDe(arrendatarioId);
      expect(solicitudes).toHaveLength(1);
      expect(solicitudes[0]!.estado).toBe('EN_REVISION');
      expect(await contar()).toEqual({
        solicitudes: 1,
        documentos: 1,
        sinDocumento: 0,
      });
    });
  });

  describe('persistencia atómica', () => {
    it('si falla el documento no queda la solicitud', async () => {
      // Se salta la validación HTTP para que la base rechace el documento con
      // el CHECK de 5 MB: la solicitud debe revertirse con él.
      const repositorio = app.get(SolicitudVerificacionRepository);

      await expect(
        repositorio.crearConDocumento(arrendatarioId, {
          nombreArchivo: 'dui.jpg',
          contenido: jpg(),
          mimeType: 'image/jpeg',
          tamanoBytes: MAX_DOCUMENTO_BYTES + 1,
        }),
      ).rejects.toThrow();

      expect(await contar()).toEqual({
        solicitudes: 0,
        documentos: 0,
        sinDocumento: 0,
      });
    });
  });

  describe('protección del documento', () => {
    it('la respuesta solo trae id, estado y creadaEn', async () => {
      const res = await cargar({ nombre: 'mi-dui-secreto.jpg' }).expect(201);

      expect(Object.keys(res.body as object).sort()).toEqual([
        'creadaEn',
        'estado',
        'id',
      ]);
      expect(res.text).not.toContain('mi-dui-secreto');
      expect(res.text).not.toContain('contenido');
    });

    it('los errores no repiten el nombre ni el contenido del archivo', async () => {
      await cargar().expect(201);

      const conflicto = await cargar({ nombre: 'mi-dui-secreto.jpg' }).expect(
        409,
      );
      const formato = await cargar({
        contenido: gif(),
        nombre: 'mi-dui-secreto.gif',
      }).expect(415);

      for (const res of [conflicto, formato]) {
        expect(res.text).not.toContain('mi-dui-secreto');
      }
    });
  });
});
