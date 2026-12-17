import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { createWriteStream, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { textoQr, type DatosQr } from './qr.ts';
import { contenidoBarras, modulosItf } from './barcode.ts';
import { nombreArchivoFactura } from './nombre.ts';
import { paginaExportacion, type ExtrasExportacion } from './exportacion.ts';
import { etiquetas } from './i18n.ts';
import { fechaLegible } from '../ui.ts';
import type { EmisorImpreso } from '../types.ts';
import { ALICUOTAS_IVA } from '../tables.ts';
import type { ItemCalculado } from '../calculo.ts';

// Representacion impresa del comprobante (RG 1415), con el codigo QR de la
// RG 4892 y el codigo de barras de la RG 1702.

export type DatosEmisor = EmisorImpreso;

export type DatosReceptor = {
  nombre: string;
  /** "CUIT", "DNI", "Id. impositivo"... */
  tipoDoc: string;
  nroDoc: string;
  condicionIva: string;
  domicilio: string;
  /**
   * Identificacion del receptor para el QR (RG 4892), que no siempre es la que
   * se imprime. En una factura de exportacion el impreso muestra el Id
   * impositivo del comprador, pero el QR lleva el CUIT de pais con tipo 80, que
   * es lo que hace Comprobantes en Linea y lo que espera el validador.
   */
  docQr?: { tipo: number; nro: string };
};

/**
 * Ejemplar del comprobante (RG 1415, Anexo II, Apartado A, Titulo I, punto c).
 *
 * El art. 14 exige dos ejemplares, original y duplicado, pero su ultimo parrafo
 * exime de imprimir el duplicado a quien lo almacena electronicamente, que es
 * el caso de la factura electronica: alcanza con el original.
 */
export type Ejemplar = 'ORIGINAL' | 'DUPLICADO' | 'COPIA';

export type DatosFactura = {
  /** 'A' | 'B' | 'C' | 'E' */
  letra: string;
  tipoCbte: number;
  nombreCbte: string;
  ptoVta: number;
  cbteNro: number;
  /** aaaammdd */
  fecha: string;
  emisor: DatosEmisor;
  receptor: DatosReceptor;
  items: (ItemCalculado & { umedNombre?: string })[];
  moneda: string;
  cotizacion: number;
  impNeto: number;
  impIVA: number;
  impTrib: number;
  impTotal: number;
  /** Desglose por alicuota; vacio en C y E */
  iva: { id: number; baseImp: number; importe: number }[];
  condicionVenta: string;
  periodoDesde?: string;
  periodoHasta?: string;
  vtoPago?: string;
  observaciones?: string;
  cae: string;
  caeVto: string;
  /** Datos propios de la factura E */
  exportacion?: {
    tipoExpo: string;
    paisDestino: string;
    incoterms?: string;
    idioma: string;
    /** 1 español, 2 ingles, 3 portugues: decide el idioma del formulario */
    idiomaId: 1 | 2 | 3;
  };
};

const A4_ANCHO = 595.28;
const MARGEN = 36;
const A4_ALTO = 841.89;
const CONTENIDO = A4_ANCHO - MARGEN * 2;
/** El pie (QR, CAE y codigo de barras) va anclado abajo, como en el formato oficial. */
const Y_PIE = 694;
const GRIS = '#555555';

const fmtMoneda = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const n2 = (v: number) => fmtMoneda.format(v);

/**
 * Genera el PDF y devuelve la ruta donde quedo.
 *
 * El nombre sale de la fecha y el cliente. Si ya existe un archivo con ese
 * nombre para OTRO comprobante, se le agrega el numero: dos facturas al mismo
 * cliente el mismo dia son normales y pisar una en silencio seria perder un
 * documento fiscal.
 */
export async function generarPdf(
  datos: DatosFactura,
  opciones: {
    dirSalida: string;
    nombreCliente: string;
    /** Nombre final del archivo. Si falta, se deriva de fecha y cliente. */
    nombreArchivo?: string;
    ejemplares?: Ejemplar[];
    exportacion?: ExtrasExportacion;
  },
): Promise<string> {
  mkdirSync(opciones.dirSalida, { recursive: true });

  // El nombre lo resuelve quien llama, que es el unico que sabe si otro
  // comprobante distinto produciria el mismo: regenerar el PDF de una factura
  // tiene que pisar el suyo, no ir acumulando copias.
  const ruta = join(opciones.dirSalida, opciones.nombreArchivo ?? nombreArchivoFactura(datos.fecha, opciones.nombreCliente));

  const doc = new PDFDocument({ size: 'A4', margin: MARGEN, info: {
    Title: `${datos.nombreCbte} ${String(datos.ptoVta).padStart(5, '0')}-${String(datos.cbteNro).padStart(8, '0')}`,
    Author: datos.emisor.razonSocial,
  } });

  const terminado = new Promise<void>((resolve, reject) => {
    const salida = createWriteStream(ruta);
    salida.on('finish', () => resolve());
    salida.on('error', reject);
    doc.pipe(salida);
  });

  // Los tres ejemplares, como emite "Comprobantes en Linea". Estrictamente
  // alcanzaria con el original —el art. 14 de la RG 1415 exime de imprimir el
  // duplicado a quien lo almacena electronicamente— pero el comprobante suele
  // presentarse ante terceros que esperan ver el formato completo de ARCA.
  const ejemplares = opciones.ejemplares ?? ['ORIGINAL', 'DUPLICADO', 'COPIA'];
  for (const [i, ejemplar] of ejemplares.entries()) {
    if (i > 0) doc.addPage();

    // La factura E usa el formato de ARCA, que es el que reconocen bancos y
    // contrapartes del exterior y ademas se emite en el idioma del comprobante.
    if (datos.exportacion) {
      paginaExportacion(doc, datos, ejemplar, opciones.exportacion ?? { monedaMostrada: datos.moneda });
      await qrEnPie(doc, datos);
      continue;
    }

    let y = MARGEN;
    y = etiquetaEjemplar(doc, ejemplar, y);
    y = encabezado(doc, datos, y);
    y = bloquePeriodo(doc, datos, y);
    y = bloqueReceptor(doc, datos, y);
    y = tablaItems(doc, datos, y);
    y = totales(doc, datos, y);
    await pie(doc, datos, y);
  }

  doc.end();
  await terminado;
  return ruta;
}

/** "ORIGINAL" / "DUPLICADO" / "COPIA", que el Anexo II pide que figuren. */
function etiquetaEjemplar(doc: PDFKit.PDFDocument, ejemplar: Ejemplar, y: number): number {
  const L = etiquetas(1);
  const texto =
    ejemplar === 'ORIGINAL' ? L.ejemplar[0] : ejemplar === 'DUPLICADO' ? L.ejemplar[1] : L.ejemplar[2];
  const alto = 18;
  doc.rect(MARGEN, y, CONTENIDO, alto).lineWidth(0.7).stroke('#000');
  doc.fontSize(10).font('Helvetica-Bold').fillColor('#000')
    .text(texto, MARGEN, y + 5, { width: CONTENIDO, align: 'center' });
  return y + alto + 4;
}

/** Caja con la letra del comprobante, encajada entre los datos del emisor y los del comprobante. */
function encabezado(doc: PDFKit.PDFDocument, d: DatosFactura, yInicio: number): number {
  const alto = 112;
  const mitad = CONTENIDO / 2;
  const letraAncho = 46;
  const letraX = MARGEN + mitad - letraAncho / 2;

  doc.rect(MARGEN, yInicio, CONTENIDO, alto).lineWidth(1).stroke('#000');
  doc.moveTo(MARGEN + mitad, yInicio).lineTo(MARGEN + mitad, yInicio + alto).stroke('#000');

  // La caja de la letra tapa la linea divisoria, como en el formato oficial.
  doc.rect(letraX, yInicio, letraAncho, 44).fillAndStroke('#fff', '#000');
  doc.fillColor('#000').fontSize(28).font('Helvetica-Bold')
    .text(d.letra, letraX, yInicio + 6, { width: letraAncho, align: 'center' });
  doc.fontSize(6.5).font('Helvetica')
    // Tres digitos, como la tabla de tipos de comprobante que publica ARCA
    // (011, 001, 019...). No confundir con los dos digitos del codigo de
    // barras: alla el largo lo fija la RG 1702 y cambiarlo rompe el ITF.
    .text(`COD. ${String(d.tipoCbte).padStart(3, '0')}`, letraX, yInicio + 34, { width: letraAncho, align: 'center' });

  // Emisor
  const izqX = MARGEN + 10;
  const izqAncho = mitad - letraAncho / 2 - 16;
  doc.fontSize(13).font('Helvetica-Bold').fillColor('#000')
    .text(d.emisor.razonSocial, izqX, yInicio + 12, { width: izqAncho });
  doc.fontSize(8).font('Helvetica').fillColor(GRIS);
  let yi = doc.y + 4;
  const lineaIzq = (etiqueta: string, valor: string) => {
    if (!valor) return;
    doc.font('Helvetica-Bold').text(etiqueta, izqX, yi, { width: izqAncho, continued: true })
      .font('Helvetica').text(` ${valor}`);
    yi = doc.y + 1;
  };
  lineaIzq('Domicilio Comercial:', d.emisor.domicilio);
  lineaIzq('Condición frente al IVA:', d.emisor.condicionIva);

  // Comprobante
  const derX = MARGEN + mitad + letraAncho / 2 + 6;
  const derAncho = mitad - letraAncho / 2 - 16;
  doc.fontSize(15).font('Helvetica-Bold').fillColor('#000')
    .text(d.nombreCbte.toUpperCase().replace(/ \(.*\)$/, ''), derX, yInicio + 12, { width: derAncho });
  doc.fontSize(8).fillColor(GRIS);
  let yd = doc.y + 4;
  const lineaDer = (etiqueta: string, valor: string) => {
    if (!valor) return;
    doc.font('Helvetica-Bold').text(etiqueta, derX, yd, { width: derAncho, continued: true })
      .font('Helvetica').text(` ${valor}`);
    yd = doc.y + 1;
  };
  lineaDer('Punto de Venta:', String(d.ptoVta).padStart(5, '0'));
  lineaDer('Comp. Nro:', String(d.cbteNro).padStart(8, '0'));
  lineaDer('Fecha de Emisión:', fechaLegible(d.fecha));
  lineaDer('CUIT:', d.emisor.cuit);
  lineaDer('Ingresos Brutos:', d.emisor.ingresosBrutos);
  lineaDer('Inicio de Actividades:', d.emisor.inicioActividades ? fechaLegible(d.emisor.inicioActividades) : '');

  return yInicio + alto + 8;
}

function bloquePeriodo(doc: PDFKit.PDFDocument, d: DatosFactura, y: number): number {
  if (!d.periodoDesde && !d.vtoPago) return y;
  const alto = 18;
  doc.rect(MARGEN, y, CONTENIDO, alto).lineWidth(0.5).stroke('#000');
  const partes: string[] = [];
  if (d.periodoDesde) partes.push(`Período Facturado Desde: ${fechaLegible(d.periodoDesde)}`);
  if (d.periodoHasta) partes.push(`Hasta: ${fechaLegible(d.periodoHasta)}`);
  if (d.vtoPago) partes.push(`Vto. para el pago: ${fechaLegible(d.vtoPago)}`);
  doc.fontSize(8).font('Helvetica').fillColor('#000')
    .text(partes.join('     '), MARGEN + 8, y + 5, { width: CONTENIDO - 16 });
  return y + alto + 8;
}

function bloqueReceptor(doc: PDFKit.PDFDocument, d: DatosFactura, y: number): number {
  const r = d.receptor;
  const filas: [string, string][][] = [
    [[`${r.tipoDoc}:`, r.nroDoc], ['Apellido y Nombre / Razón Social:', r.nombre]],
    [['Condición frente al IVA:', r.condicionIva], ['Domicilio:', r.domicilio]],
    [['Condición de venta:', d.condicionVenta], ...(d.exportacion
      ? [['Destino:', d.exportacion.paisDestino] as [string, string]]
      : [])],
  ];
  if (d.exportacion) {
    filas.push([
      ['Tipo de exportación:', d.exportacion.tipoExpo],
      ...(d.exportacion.incoterms ? [['Incoterms:', d.exportacion.incoterms] as [string, string]] : []),
    ]);
  }

  const alto = filas.length * 13 + 8;
  doc.rect(MARGEN, y, CONTENIDO, alto).lineWidth(0.5).stroke('#000');
  doc.fontSize(8).fillColor('#000');

  filas.forEach((fila, i) => {
    const fy = y + 6 + i * 13;
    fila.forEach(([etiqueta, valor], j) => {
      const x = MARGEN + 8 + j * (CONTENIDO / 2);
      doc.font('Helvetica-Bold').text(etiqueta, x, fy, { width: CONTENIDO / 2 - 16, continued: true })
        .font('Helvetica').text(` ${valor || '-'}`);
    });
  });

  return y + alto + 8;
}

function tablaItems(doc: PDFKit.PDFDocument, d: DatosFactura, y: number): number {
  const conIva = d.iva.length > 0;
  // En A/B se discrimina la alicuota por item; en C y E no hay IVA que mostrar.
  const cols = conIva
    ? [
        { t: 'Código', w: 52, a: 'left' as const },
        { t: 'Producto / Servicio', w: 168, a: 'left' as const },
        { t: 'Cant.', w: 42, a: 'right' as const },
        { t: 'P. Unit.', w: 66, a: 'right' as const },
        { t: 'Neto', w: 66, a: 'right' as const },
        { t: 'IVA', w: 42, a: 'right' as const },
        { t: 'Subtotal', w: 87, a: 'right' as const },
      ]
    : [
        { t: 'Código', w: 60, a: 'left' as const },
        { t: 'Producto / Servicio', w: 203, a: 'left' as const },
        { t: 'Cant.', w: 50, a: 'right' as const },
        { t: 'U.M.', w: 62, a: 'right' as const },
        { t: 'P. Unit.', w: 78, a: 'right' as const },
        { t: 'Subtotal', w: 70, a: 'right' as const },
      ];

  const altoFila = 14;
  const altoCabecera = 16;
  doc.rect(MARGEN, y, CONTENIDO, altoCabecera).fillAndStroke('#e8e8e8', '#000');
  doc.fillColor('#000').fontSize(7.5).font('Helvetica-Bold');
  let x = MARGEN;
  for (const col of cols) {
    doc.text(col.t, x + 4, y + 5, { width: col.w - 8, align: col.a });
    x += col.w;
  }

  let fy = y + altoCabecera;
  doc.font('Helvetica').fontSize(7.5);
  for (const [i, it] of d.items.entries()) {
    const alic = it.ivaId !== undefined
      ? (ALICUOTAS_IVA.find((a) => a.id === it.ivaId)?.desc ?? '')
      : '';
    // La columna "Codigo" lleva el numero de linea, como lo imprime el RCEL de
    // ARCA; el codigo propio del item, si lo hay, va delante de la descripcion.
    // Es la misma convencion que usa la tabla de exportacion.
    const nro = String(i + 1).padStart(4, '0');
    const desc = it.codigo ? `${it.codigo} - ${it.descripcion}` : it.descripcion;
    const valores = conIva
      ? [nro, desc, String(it.cantidad), n2(it.precioUnitario), n2(it.neto), alic, n2(it.neto + it.iva)]
      : [nro, desc, String(it.cantidad), it.umedNombre ?? String(it.umed ?? ''), n2(it.precioUnitario), n2(it.totalItem)];

    // La descripcion puede ocupar varias lineas: la fila crece con ella.
    const anchoDesc = (cols[1] as { w: number }).w - 8;
    const alturaDesc = doc.heightOfString(desc, { width: anchoDesc });
    const alturaFila = Math.max(altoFila, alturaDesc + 6);

    x = MARGEN;
    cols.forEach((col, i) => {
      doc.fillColor('#000').text(valores[i] ?? '', x + 4, fy + 4, { width: col.w - 8, align: col.a });
      x += col.w;
    });
    fy += alturaFila;
    doc.moveTo(MARGEN, fy).lineTo(MARGEN + CONTENIDO, fy).lineWidth(0.25).stroke('#cccccc');
  }

  doc.rect(MARGEN, y, CONTENIDO, fy - y).lineWidth(0.5).stroke('#000');
  return fy + 8;
}

function totales(doc: PDFKit.PDFDocument, d: DatosFactura, y: number): number {
  const anchoCaja = 220;
  const x = MARGEN + CONTENIDO - anchoCaja;
  const lineas: [string, string][] = [];

  if (d.iva.length > 0) {
    lineas.push(['Subtotal:', n2(d.impNeto)]);
    for (const a of d.iva) {
      const desc = ALICUOTAS_IVA.find((al) => al.id === a.id)?.desc ?? String(a.id);
      lineas.push([`IVA ${desc}:`, n2(a.importe)]);
    }
    if (d.impTrib > 0) lineas.push(['Otros tributos:', n2(d.impTrib)]);
  } else if (d.impTrib > 0) {
    lineas.push(['Subtotal:', n2(d.impNeto)]);
    lineas.push(['Otros tributos:', n2(d.impTrib)]);
  }
  lineas.push([`Importe Total (${d.moneda}):`, n2(d.impTotal)]);

  const alto = lineas.length * 14 + 8;
  doc.rect(x, y, anchoCaja, alto).lineWidth(0.5).stroke('#000');
  lineas.forEach(([etiqueta, valor], i) => {
    const ultima = i === lineas.length - 1;
    doc.fontSize(ultima ? 10 : 8).font(ultima ? 'Helvetica-Bold' : 'Helvetica').fillColor('#000');
    const fy = y + 5 + i * 14;
    doc.text(etiqueta, x + 8, fy, { width: anchoCaja / 2 - 8 });
    doc.text(valor, x + anchoCaja / 2, fy, { width: anchoCaja / 2 - 10, align: 'right' });
  });

  let yFin = y + alto;

  // En moneda extranjera hay que dejar constancia de la cotizacion aplicada.
  if (d.moneda !== 'PES' && d.cotizacion !== 1) {
    doc.fontSize(7.5).font('Helvetica').fillColor(GRIS).text(
      `Cotización aplicada: 1 ${d.moneda} = ${d.cotizacion} ARS  ·  Equivalente en pesos: ${n2(d.impTotal * d.cotizacion)}`,
      x - 140, yFin + 4, { width: anchoCaja + 140, align: 'right' },
    );
    yFin = doc.y;
  }

  if (d.observaciones) {
    doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#000').text('Observaciones:', MARGEN, y + 4);
    doc.font('Helvetica').fillColor(GRIS).text(d.observaciones, MARGEN, doc.y + 1, { width: CONTENIDO - anchoCaja - 16 });
    yFin = Math.max(yFin, doc.y);
  }

  return yFin + 10;
}

function datosQrDe(d: DatosFactura): DatosQr {
  return {
    fecha: d.fecha,
    cuit: d.emisor.cuit,
    ptoVta: d.ptoVta,
    tipoCmp: d.tipoCbte,
    nroCmp: d.cbteNro,
    importe: d.impTotal,
    moneda: d.moneda,
    ctz: d.cotizacion,
    cae: d.cae,
    ...(d.receptor.docQr ? { tipoDocRec: d.receptor.docQr.tipo, nroDocRec: d.receptor.docQr.nro } : {}),
  };
}

/** Pie del formato de exportacion: QR a la izquierda con la leyenda de ARCA. */
async function qrEnPie(doc: PDFKit.PDFDocument, d: DatosFactura): Promise<void> {
  const png = await QRCode.toBuffer(textoQr(datosQrDe(d)), { margin: 0, width: 240, errorCorrectionLevel: 'M' });
  const lado = 76;
  const x = 28;
  const y = 841.89 - 28 - 86;
  doc.image(png, x, y, { width: lado, height: lado });
  const L = etiquetas(d.exportacion?.idiomaId ?? 1);
  doc.fontSize(8.5).font('Helvetica-BoldOblique').fillColor('#000')
    .text(L.autorizado, x + lado + 14, y + 44, { width: 220 });
  doc.fontSize(5.5).font('Helvetica-Bold').fillColor(GRIS)
    .text(L.descargo, x + lado + 14, y + 60, { width: 400 });
}

async function pie(doc: PDFKit.PDFDocument, d: DatosFactura, y: number): Promise<void> {
  const datosQr = datosQrDe(d);

  const pngQr = await QRCode.toBuffer(textoQr(datosQr), { margin: 0, width: 220, errorCorrectionLevel: 'M' });

  // Si los items llegaron hasta donde va el pie, el pie pasa a una hoja nueva
  // en vez de encimarse. Con pocos items queda el blanco del medio, que es como
  // se ve cualquier factura.
  if (y > Y_PIE) doc.addPage();
  const yQr = Y_PIE;

  const ladoQr = 78;
  doc.image(pngQr, MARGEN, yQr, { width: ladoQr, height: ladoQr });

  const xDer = MARGEN + ladoQr + 14;
  const anchoDer = CONTENIDO - ladoQr - 14;

  doc.fontSize(10).font('Helvetica-Bold').fillColor('#000')
    .text(`CAE N°: ${d.cae}`, xDer, yQr + 4, { width: anchoDer });
  doc.fontSize(9).font('Helvetica')
    .text(`Fecha de Vto. de CAE: ${fechaLegible(d.caeVto)}`, xDer, doc.y + 2, { width: anchoDer });

  // Codigo de barras ITF (RG 1702) debajo del CAE.
  try {
    const digitos = contenidoBarras({
      cuit: d.emisor.cuit, tipoCbte: d.tipoCbte, ptoVta: d.ptoVta, cae: d.cae, caeVto: d.caeVto,
    });
    dibujarBarras(doc, digitos, xDer, doc.y + 6, anchoDer, 26);
  } catch {
    // Un comprobante sin CAE valido (rechazado) no lleva codigo de barras.
  }

  doc.fontSize(6.5).font('Helvetica').fillColor(GRIS).text(
    'Comprobante autorizado por ARCA. Esta representación impresa es válida como comprobante ' +
      'conforme a la RG 1415 y concordantes.',
    MARGEN, A4_ALTO - MARGEN - 18, { width: CONTENIDO, align: 'center' },
  );
}

/** Dibuja el ITF escalando los modulos para ocupar el ancho disponible. */
function dibujarBarras(
  doc: PDFKit.PDFDocument,
  digitos: string,
  x: number,
  y: number,
  anchoMax: number,
  alto: number,
): void {
  const modulos = modulosItf(digitos);
  const unidades = modulos.reduce((acc, m) => acc + (m.ancho ? 3 : 1), 0);
  const u = Math.min(anchoMax / unidades, 1.4);

  doc.fillColor('#000');
  let cx = x;
  for (const m of modulos) {
    const w = (m.ancho ? 3 : 1) * u;
    if (m.barra) doc.rect(cx, y, w, alto).fill('#000');
    cx += w;
  }
  doc.fontSize(6).fillColor(GRIS).text(digitos, x, y + alto + 2, { width: anchoMax });
}
