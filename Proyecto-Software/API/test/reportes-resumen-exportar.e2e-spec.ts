import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { crearApp } from './helpers/crear-app.js';
import { PrismaService } from '@Prisma/services';

/**
 * Exportación del resumen comparativo a CSV (H26, BE-26.2) contra la base real
 * (DATABASE_URL).
 *
 * Crea sus propios usuarios y bienes, con fechas relativas a hoy en El
 * Salvador. Con ULTIMO_MES el arrendador A tiene, entre otros:
 *
 *   Salón de eventos     250.00   33.3   4.5 (2 reseñas)
 *   Taladro industrial     0.00   Sin días disponibles   Sin calificaciones
 *
 * y bienes sin movimientos cuyos títulos prueban el escape y la protección
 * contra fórmulas. El arrendador B tiene un bien que A nunca debe ver y el
 * arrendador C no tiene bienes. Todo se borra al final.
 */
describe('GET /reportes/resumen/exportar (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const sufijo = Date.now().toString(36);
  const password = 'Str0ngPass';

  const usuario = (prefijo: string, rol: 'ARRENDADOR' | 'ARRENDATARIO') => ({
    nombreUsuario: `${prefijo}_${sufijo}`,
    email: `${prefijo}_${sufijo}@example.com`,
    password,
    rol,
  });
  const arrendadorA = usuario('csv_a', 'ARRENDADOR');
  const arrendadorB = usuario('csv_b', 'ARRENDADOR');
  const arrendadorC = usuario('csv_c', 'ARRENDADOR');
  const arrendatario = usuario('csv_inq', 'ARRENDATARIO');

  const sesion = {
    A: { token: '', id: '' },
    B: { token: '', id: '' },
    C: { token: '', id: '' },
    inquilino: { token: '', id: '' },
  };

  const ENCABEZADO =
    'Bien,Ingresos (USD),Tasa de ocupación (%),Calificación promedio,Reseñas';

  const MS_POR_DIA = 24 * 60 * 60 * 1000;
  const haceDias = (n: number) => new Date(Date.now() - n * MS_POR_DIA);
  const texto = (fecha: Date) => fecha.toISOString().slice(0, 10);
  const hoy = () =>
    new Date(
      `${new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/El_Salvador',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date())}T00:00:00.000Z`,
    );
  const diaHace = (n: number) => new Date(hoy().getTime() - n * MS_POR_DIA);

  const TITULOS = {
    salon: `Salón de eventos ${sufijo}`,
    taladro: `Taladro industrial ${sufijo}`,
    formula: `=SUMA(1+1) ${sufijo}`,
    comillas: `Casa, "grande" ${sufijo}`,
    arroba: `@Sala, VIP ${sufijo}`,
    mas: `+Oferta ${sufijo}`,
    menos: `-10 descuento ${sufijo}`,
    guion: `Ñandú-cañón ${sufijo}`,
    // Por la API no se pueden crear (CreateBienDto recorta el título); aquí
    // se insertan directo en la base para probar la defensa en profundidad.
    tabulador: `\tTabulador ${sufijo}`,
    retorno: `\r=Retorno ${sufijo}`,
    camara: `Cámara 360 ${sufijo}`,
  };
  const bienes: Record<keyof typeof TITULOS, string> = {
    tabulador: '',
    retorno: '',
    salon: '',
    taladro: '',
    formula: '',
    comillas: '',
    arroba: '',
    mas: '',
    menos: '',
    guion: '',
    camara: '',
  };

  const crearBien = async (duenoId: string, titulo: string) =>
    (
      await prisma.bien.create({
        data: {
          arrendadorId: duenoId,
          tipo: 'EQUIPO',
          categoria: 'Pruebas',
          titulo,
          descripcion: 'Bien de prueba e2e',
          precio: 10,
          unidadCobro: 'DIA',
          departamento: 'San Salvador',
          municipio: 'San Salvador',
        },
      })
    ).id;

  const crearReserva = async (
    bienId: string,
    estado: 'FINALIZADA' | 'CONFIRMADA',
    inicio: number,
    fin: number,
  ) =>
    (
      await prisma.reserva.create({
        data: {
          bienId,
          arrendatarioId: sesion.inquilino.id,
          fechaInicio: diaHace(inicio),
          fechaFin: diaHace(fin),
          estado,
          finalizadaEn: estado === 'FINALIZADA' ? diaHace(fin) : null,
        },
      })
    ).id;

  const crearPago = (reservaId: string, alquiler: string, fechaHora: Date) =>
    prisma.pago.create({
      data: {
        reservaId,
        modalidad: 'TARJETA',
        importeAlquiler: alquiler,
        importeDeposito: '0.00',
        total: alquiler,
        estado: 'SIMULADO_EXITOSO',
        fechaHora,
        comprobanteId: randomUUID(),
        ultimosCuatro: '4242',
      },
    });

  const crearResena = (reservaId: string, puntuacion: number) =>
    prisma.resena.create({
      data: {
        reservaId,
        autorId: sesion.inquilino.id,
        tipo: 'BIEN',
        puntuacion,
      },
    });

  /** Lee el cuerpo como bytes, sin decodificar, para ver el BOM real. */
  const comoBytes = (
    res: request.Response,
    listo: (error: Error | null, cuerpo: Buffer) => void,
  ) => {
    // En Node, la respuesta que recibe el parser es el flujo HTTP.
    const flujo = res as unknown as NodeJS.ReadableStream;
    const partes: Buffer[] = [];
    flujo.on('data', (parte: Buffer) => partes.push(parte));
    flujo.on('end', () => listo(null, Buffer.concat(partes)));
  };

  const exportar = (query = '', token = sesion.A.token) =>
    request(app.getHttpServer())
      .get(`/api/v1/reportes/resumen/exportar${query}`)
      .set('Authorization', `Bearer ${token}`)
      .buffer(true)
      .parse(comoBytes);

  /** Para los errores: la respuesta se interpreta como JSON, si lo es. */
  const exportarError = (query = '', token = sesion.A.token) =>
    request(app.getHttpServer())
      .get(`/api/v1/reportes/resumen/exportar${query}`)
      .set('Authorization', `Bearer ${token}`);

  const resumenJson = async (query = '', token = sesion.A.token) =>
    (
      await request(app.getHttpServer())
        .get(`/api/v1/reportes/resumen${query}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200)
    ).body as {
      periodo: { desde: string; hasta: string };
      bienes: {
        titulo: string;
        ingresos: number;
        tasaOcupacion: number | null;
        calificacionPromedio: number | null;
        totalResenas: number;
      }[];
    };

  /**
   * Lector CSV mínimo para la prueba: campos entre comillas con comillas
   * duplicadas, separador coma y CRLF al final de cada registro.
   */
  const leerCsv = (contenido: string): string[][] => {
    const registros: string[][] = [];
    let campos: string[] = [];
    let campo = '';
    let entreComillas = false;
    for (let i = 0; i < contenido.length; i++) {
      const c = contenido[i];
      if (entreComillas) {
        if (c === '"' && contenido[i + 1] === '"') {
          campo += '"';
          i++;
        } else if (c === '"') {
          entreComillas = false;
        } else {
          campo += c;
        }
      } else if (c === '"') {
        entreComillas = true;
      } else if (c === ',') {
        campos.push(campo);
        campo = '';
      } else if (c === '\r' && contenido[i + 1] === '\n') {
        campos.push(campo);
        registros.push(campos);
        campos = [];
        campo = '';
        i++;
      } else {
        campo += c;
      }
    }
    expect(campo).toBe('');
    expect(campos).toEqual([]);
    return registros;
  };

  /** El CSV como texto, comprobando antes el BOM real de los bytes. */
  const textoCsv = (cuerpo: Buffer) => {
    expect([...cuerpo.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    return cuerpo.subarray(3).toString('utf8');
  };

  /** Lo que el CSV debería tener para una fila del JSON del resumen. */
  const esperado = (
    fila: Awaited<ReturnType<typeof resumenJson>>['bienes'][0],
  ) => [
    /^[\t\r=+\-@]/.test(fila.titulo) ? `'${fila.titulo}` : fila.titulo,
    fila.ingresos.toFixed(2),
    fila.tasaOcupacion === null
      ? 'Sin días disponibles'
      : fila.tasaOcupacion.toFixed(1),
    fila.calificacionPromedio === null
      ? 'Sin calificaciones'
      : fila.calificacionPromedio.toFixed(1),
    String(fila.totalResenas),
  ];

  const registrarYEntrar = async (datos: ReturnType<typeof usuario>) => {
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

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);

    sesion.A = await registrarYEntrar(arrendadorA);
    sesion.B = await registrarYEntrar(arrendadorB);
    sesion.C = await registrarYEntrar(arrendadorC);
    sesion.inquilino = await registrarYEntrar(arrendatario);

    for (const clave of Object.keys(TITULOS) as (keyof typeof TITULOS)[]) {
      const dueno = clave === 'camara' ? sesion.B.id : sesion.A.id;
      bienes[clave] = await crearBien(dueno, TITULOS[clave]);
    }

    // Salón: 10 de 30 días ocupados (33.3 %), 250.00 y reseñas de 5 y 4.
    const r1 = await crearReserva(bienes.salon, 'FINALIZADA', 29, 25);
    await crearPago(r1, '100.00', haceDias(28));
    await crearResena(r1, 5);
    const r2 = await crearReserva(bienes.salon, 'FINALIZADA', 19, 15);
    await crearPago(r2, '150.00', haceDias(18));
    await crearResena(r2, 4);

    // Taladro: todo el mes bloqueado (sin días disponibles) y una renta vieja
    // que solo entra en el último año.
    await prisma.bloqueoFecha.create({
      data: {
        bienId: bienes.taladro,
        fechaInicio: diaHace(29),
        fechaFin: diaHace(0),
      },
    });
    const r3 = await crearReserva(bienes.taladro, 'FINALIZADA', 104, 100);
    await crearPago(r3, '80.00', haceDias(103));
    await crearResena(r3, 5);

    // Cámara de B: 500.00 que A nunca debe ver.
    const r4 = await crearReserva(bienes.camara, 'CONFIRMADA', 9, 0);
    await crearPago(r4, '500.00', haceDias(5));
  });

  afterAll(async () => {
    const ids = Object.values(bienes).filter(Boolean);
    if (ids.length > 0) {
      const deLasReservas = { reserva: { bienId: { in: ids } } };
      await prisma.resena.deleteMany({ where: deLasReservas });
      await prisma.pago.deleteMany({ where: deLasReservas });
      await prisma.reserva.deleteMany({ where: { bienId: { in: ids } } });
      await prisma.bloqueoFecha.deleteMany({ where: { bienId: { in: ids } } });
      await prisma.bien.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.usuario.deleteMany({
      where: {
        email: {
          in: [
            arrendadorA.email,
            arrendadorB.email,
            arrendadorC.email,
            arrendatario.email,
          ],
        },
      },
    });
    await app.close();
  });

  describe('respuesta 200', () => {
    it('es un CSV descargable con las fechas del último mes en el nombre', async () => {
      const res = await exportar().expect(200);
      const desde = texto(diaHace(29));
      const hasta = texto(hoy());

      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['content-disposition']).toBe(
        `attachment; filename="resumen-desempeno_${desde}_${hasta}.csv"`,
      );
      expect(Number(res.headers['content-length'])).toBe(res.body.length);
      expect(Buffer.isBuffer(res.body)).toBe(true);
    });

    it('envía Cache-Control: no-store, porque el archivo trae ingresos', async () => {
      const res = await exportar().expect(200);

      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('el resumen JSON no cambia sus cabeceras: no lleva no-store', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/reportes/resumen')
        .set('Authorization', `Bearer ${sesion.A.token}`)
        .expect(200);

      expect(res.headers['cache-control'] ?? '').not.toContain('no-store');
    });

    it('empieza con el BOM, usa CRLF en todas las líneas y el encabezado exacto', async () => {
      const res = await exportar().expect(200);
      const csv = textoCsv(res.body);

      expect(csv.startsWith(`${ENCABEZADO}\r\n`)).toBe(true);
      expect(csv.endsWith('\r\n')).toBe(true);
      expect(csv).not.toMatch(/\r\n\r\n/);
    });

    it('ULTIMO_MES: los valores esperados del Salón y del Taladro', async () => {
      const filas = leerCsv(textoCsv((await exportar().expect(200)).body));

      expect(filas).toContainEqual([
        TITULOS.salon,
        '250.00',
        '33.3',
        '4.5',
        '2',
      ]);
      expect(filas).toContainEqual([
        TITULOS.taladro,
        '0.00',
        'Sin días disponibles',
        'Sin calificaciones',
        '0',
      ]);
    });

    it('protege las fórmulas y escapa comas y comillas, con 5 columnas en cada fila', async () => {
      const res = await exportar().expect(200);
      const csv = textoCsv(res.body);
      const filas = leerCsv(csv);

      // Texto exacto en el archivo.
      expect(csv).toContain(
        `'=SUMA(1+1) ${sufijo},0.00,0.0,Sin calificaciones,0\r\n`,
      );
      expect(csv).toContain(
        `"Casa, ""grande"" ${sufijo}",0.00,0.0,Sin calificaciones,0\r\n`,
      );
      expect(csv).toContain(
        `"'@Sala, VIP ${sufijo}",0.00,0.0,Sin calificaciones,0\r\n`,
      );
      expect(csv).toContain(`'+Oferta ${sufijo},`);
      expect(csv).toContain(`'-10 descuento ${sufijo},`);
      // Un guion en medio no se protege; tildes y eñes se conservan.
      expect(csv).toContain(`\r\nÑandú-cañón ${sufijo},`);

      for (const fila of filas) expect(fila).toHaveLength(5);
      expect(filas.map((fila) => fila[0])).toContain(`'=SUMA(1+1) ${sufijo}`);
      expect(filas.map((fila) => fila[0])).toContain(
        `Casa, "grande" ${sufijo}`,
      );
    });

    it('protege los títulos guardados con tabulador o retorno de carro inicial, con 5 columnas', async () => {
      const res = await exportar().expect(200);
      const csv = textoCsv(res.body);
      const filas = leerCsv(csv);

      // Tabulador: sin comillas, porque el separador es la coma.
      expect(csv).toContain(
        `\r\n'\tTabulador ${sufijo},0.00,0.0,Sin calificaciones,0\r\n`,
      );
      // Retorno de carro: entre comillas, con la comilla simple dentro.
      expect(csv).toContain(
        `\r\n"'\r=Retorno ${sufijo}",0.00,0.0,Sin calificaciones,0\r\n`,
      );
      expect(filas).toContainEqual([
        `'\tTabulador ${sufijo}`,
        '0.00',
        '0.0',
        'Sin calificaciones',
        '0',
      ]);
      expect(filas).toContainEqual([
        `'\r=Retorno ${sufijo}`,
        '0.00',
        '0.0',
        'Sin calificaciones',
        '0',
      ]);
      for (const fila of filas) expect(fila).toHaveLength(5);
    });

    it('la respuesta JSON del resumen no cambia: los títulos siguen sin la comilla', async () => {
      const { bienes: filas } = await resumenJson();

      expect(filas.map((fila) => fila.titulo)).toContain(TITULOS.formula);
      expect(filas.map((fila) => fila.titulo)).not.toContain(
        `'${TITULOS.formula}`,
      );
    });
  });

  describe('coincide con GET /reportes/resumen', () => {
    it.each([
      ['sin periodo (ULTIMO_MES)', ''],
      ['ULTIMO_MES', '?periodo=ULTIMO_MES'],
      ['ULTIMOS_3_MESES', '?periodo=ULTIMOS_3_MESES'],
      ['ULTIMO_ANIO', '?periodo=ULTIMO_ANIO'],
      [
        'RANGO',
        `?periodo=RANGO&desde=${texto(diaHace(120))}&hasta=${texto(diaHace(20))}`,
      ],
    ])(
      '%s: mismas filas, mismo orden, mismos valores y el periodo en el nombre',
      async (_, query) => {
        const [json, res] = await Promise.all([
          resumenJson(query),
          exportar(query).expect(200),
        ]);
        const [encabezado, ...filas] = leerCsv(textoCsv(res.body));

        expect(encabezado.join(',')).toBe(ENCABEZADO);
        expect(filas).toEqual(json.bienes.map(esperado));
        expect(res.headers['content-disposition']).toBe(
          `attachment; filename="resumen-desempeno_${json.periodo.desde}_${json.periodo.hasta}.csv"`,
        );
      },
    );

    it('RANGO: el nombre lleva las fechas del rango pedido', async () => {
      const res = await exportar(
        '?periodo=RANGO&desde=2026-01-01&hasta=2026-12-31',
      ).expect(200);

      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="resumen-desempeno_2026-01-01_2026-12-31.csv"',
      );
    });

    it('fuera de RANGO ignora desde y hasta: el nombre usa el periodo resuelto', async () => {
      const res = await exportar(
        '?periodo=ULTIMO_ANIO&desde=2020-01-01&hasta=no-es-fecha',
      ).expect(200);

      expect(res.headers['content-disposition']).toBe(
        `attachment; filename="resumen-desempeno_${texto(diaHace(364))}_${texto(hoy())}.csv"`,
      );
    });
  });

  describe('solo los bienes del arrendador de la sesión', () => {
    it('A no ve el bien de B, y B solo ve el suyo', async () => {
      const deA = leerCsv(textoCsv((await exportar().expect(200)).body));
      expect(deA.map((fila) => fila[0])).not.toContain(TITULOS.camara);

      const deB = leerCsv(
        textoCsv((await exportar('', sesion.B.token).expect(200)).body),
      );
      expect(deB).toEqual([
        ENCABEZADO.split(','),
        [TITULOS.camara, '500.00', '33.3', 'Sin calificaciones', '0'],
      ]);
    });

    it('un arrendador sin bienes recibe solo el encabezado', async () => {
      const res = await exportar('', sesion.C.token).expect(200);

      expect(
        res.body.equals(Buffer.from(`\uFEFF${ENCABEZADO}\r\n`, 'utf8')),
      ).toBe(true);
    });

    it('rechaza un arrendadorId en la query: el arrendador sale del token', async () => {
      const res = await exportarError(`?arrendadorId=${sesion.B.id}`).expect(
        400,
      );

      expect(res.headers['content-type']).toMatch(/^application\/json/);
      expect(res.headers['content-disposition']).toBeUndefined();
    });
  });

  describe('errores en JSON, nunca CSV', () => {
    const esJson = (res: request.Response) => {
      expect(res.headers['content-type']).toMatch(/^application\/json/);
      expect(res.headers['content-disposition']).toBeUndefined();
      expect(res.text.startsWith('\uFEFF')).toBe(false);
    };

    it.each([
      ['?periodo=RANGO&desde=2026-01-01', 'Completa las fechas del rango.'],
      ['?periodo=RANGO', 'Completa las fechas del rango.'],
      [
        '?periodo=RANGO&desde=01/01/2026&hasta=2026-01-31',
        'Usa el formato AAAA-MM-DD.',
      ],
      [
        '?periodo=RANGO&desde=2026-02-30&hasta=2026-03-31',
        'Usa el formato AAAA-MM-DD.',
      ],
      [
        '?periodo=RANGO&desde=2026-02-10&hasta=2026-02-01',
        'La fecha final no puede ser anterior a la inicial.',
      ],
      [
        '?periodo=RANGO&desde=2026-01-01&hasta=2027-01-01',
        'El rango no puede ser mayor a 365 días.',
      ],
    ])('%s responde 400 con "%s"', async (query, mensaje) => {
      const res = await exportarError(query).expect(400);

      esJson(res);
      expect(res.body.message).toBe(mensaje);
    });

    it('un periodo fuera de la lista responde 400', async () => {
      const res = await exportarError('?periodo=SEMANA').expect(400);

      esJson(res);
      expect(res.body.statusCode).toBe(400);
    });

    it('sin token responde 401', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/reportes/resumen/exportar')
        .expect(401);

      esJson(res);
    });

    it('un arrendatario recibe 403', async () => {
      const res = await exportarError('', sesion.inquilino.token).expect(403);

      esJson(res);
    });
  });
});
