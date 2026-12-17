import { etiquetas, separadorDecimal, type Idioma } from './i18n.ts';
import { fechaLegible } from '../ui.ts';
import type { DatosFactura, Ejemplar } from './factura.ts';

// Representacion impresa de la factura E, siguiendo el formato que emite
// "Comprobantes en Linea".
//
// Que se parezca no es capricho: el comprobante lo reciben bancos, contadores y
// la contraparte del exterior, que ya conocen ese formato. Un documento que se
// ve distinto genera preguntas aunque sea igual de valido.

const A4_ANCHO = 595.28;
const A4_ALTO = 841.89;
const MARGEN = 28;
const CONTENIDO = A4_ANCHO - MARGEN * 2;
const GRIS = '#444444';
const LINEA = 0.7;

/** Sin separador de miles y con la coma o el punto que use el idioma. */
function fmtCon(locale: string) {
  return (n: number, d: number) =>
    n.toLocaleString(locale, { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: false });
}

export type ExtrasExportacion = {
  /** "USD - Dolar Estadounidense" */
  monedaMostrada: string;
  /** "ESTADOS UNIDOS - Persona Juridica" */
  cuitPaisDesc?: string;
  paisNombre?: string;
};

/** Dibuja una pagina completa. Devuelve nada: el layout es de altura fija. */
export function paginaExportacion(
  doc: PDFKit.PDFDocument,
  d: DatosFactura,
  ejemplar: Ejemplar,
  extras: ExtrasExportacion,
): void {
  const idioma = (d.exportacion?.idiomaId ?? 1) as Idioma;
  const L = etiquetas(idioma);
  const fmt = fmtCon(separadorDecimal(idioma));
  const nombreEjemplar =
    ejemplar === 'ORIGINAL' ? L.ejemplar[0] : ejemplar === 'DUPLICADO' ? L.ejemplar[1] : L.ejemplar[2];

  let y = MARGEN;
  y = cajaEjemplar(doc, nombreEjemplar, y);
  y = cabecera(doc, d, L, y);
  y = cajaCliente(doc, d, L, extras, y);
  y = cajaMoneda(doc, d, L, extras, y);
  y = cajaPago(doc, d, L, y);
  tablaItems(doc, d, L, extras, y, fmt);
  pie(doc, d, L, extras, fmt);
}

function marco(doc: PDFKit.PDFDocument, y: number, alto: number): void {
  doc.rect(MARGEN, y, CONTENIDO, alto).lineWidth(LINEA).stroke('#000');
}

function cajaEjemplar(doc: PDFKit.PDFDocument, texto: string, y: number): number {
  const alto = 18;
  marco(doc, y, alto);
  doc.fontSize(10).font('Helvetica-Bold').fillColor('#000')
    .text(texto, MARGEN, y + 5, { width: CONTENIDO, align: 'center' });
  return y + alto;
}

/** Etiqueta en negrita y valor al lado, en una linea. */
function par(
  doc: PDFKit.PDFDocument,
  etiqueta: string,
  valor: string,
  x: number,
  y: number,
  ancho: number,
  opciones: { tam?: number; negritaValor?: boolean } = {},
): number {
  const tam = opciones.tam ?? 7.5;
  doc.fontSize(tam).font('Helvetica-Bold').fillColor('#000')
    .text(etiqueta, x, y, { width: ancho, continued: true })
    .font(opciones.negritaValor ? 'Helvetica-Bold' : 'Helvetica')
    .text(` ${valor}`);
  return doc.y;
}

function cabecera(doc: PDFKit.PDFDocument, d: DatosFactura, L: ReturnType<typeof etiquetas>, y: number): number {
  const alto = 112;
  const mitad = CONTENIDO / 2;
  const letraAncho = 50;
  const letraX = MARGEN + mitad - letraAncho / 2;

  marco(doc, y, alto);
  doc.moveTo(MARGEN + mitad, y).lineTo(MARGEN + mitad, y + alto).lineWidth(LINEA).stroke('#000');

  // Caja de la letra, montada sobre la divisoria como en el formato oficial.
  doc.rect(letraX, y, letraAncho, 36).fillAndStroke('#fff', '#000');
  doc.fillColor('#000').fontSize(22).font('Helvetica-Bold')
    .text(d.letra, letraX, y + 4, { width: letraAncho, align: 'center' });
  doc.fontSize(6.5).font('Helvetica')
    // Tres digitos, igual que en la factura nacional: ver el comentario en factura.ts.
    .text(`COD. ${String(d.tipoCbte).padStart(3, '0')}`, letraX, y + 27, { width: letraAncho, align: 'center' });

  // Izquierda: nombre centrado arriba y despues los datos del emisor.
  const izqX = MARGEN + 8;
  const izqAncho = mitad - letraAncho / 2 - 14;
  doc.fontSize(10).font('Helvetica-Bold')
    .text(d.emisor.razonSocial.toUpperCase(), izqX, y + 8, { width: izqAncho, align: 'center' });

  let yi = y + 52;
  yi = par(doc, L.companyName, d.emisor.razonSocial.toUpperCase(), izqX, yi, izqAncho) + 2;
  yi = par(doc, L.address, d.emisor.domicilio || '-', izqX, yi, izqAncho) + 2;
  par(doc, L.vatCondition, d.emisor.condicionIva || '-', izqX, yi, izqAncho);

  // Derecha: titulo y datos del comprobante.
  const derX = MARGEN + mitad + letraAncho / 2 + 8;
  const derAncho = mitad - letraAncho / 2 - 14;
  doc.fontSize(12).font('Helvetica-Bold').fillColor('#000')
    .text(L.titulo, derX, y + 10, { width: derAncho });

  let yd = y + 34;
  const nro = `${String(d.ptoVta).padStart(5, '0')}-${String(d.cbteNro).padStart(8, '0')}`;
  yd = par(doc, L.invoiceNo, nro, derX, yd, derAncho, { negritaValor: true }) + 2;
  yd = par(doc, L.invoiceDate, fechaLegible(d.fecha), derX, yd, derAncho, { negritaValor: true }) + 4;
  yd = par(doc, L.cuit, d.emisor.cuit, derX, yd, derAncho) + 2;
  yd = par(doc, L.grossIncome, d.emisor.ingresosBrutos || '-', derX, yd, derAncho) + 2;
  yd = par(doc, L.startDate, d.emisor.inicioActividades ? fechaLegible(d.emisor.inicioActividades) : '-', derX, yd, derAncho) + 3;
  // La leyenda es la que justifica que no se discrimine IVA.
  doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#000')
    .text(L.leyendaExenta, derX, yd, { width: derAncho });

  return y + alto;
}

function cajaCliente(
  doc: PDFKit.PDFDocument,
  d: DatosFactura,
  L: ReturnType<typeof etiquetas>,
  extras: ExtrasExportacion,
  y: number,
): number {
  const alto = 52;
  marco(doc, y, alto);
  const mitad = CONTENIDO / 2;

  par(doc, L.customer, d.receptor.nombre, MARGEN + 8, y + 7, mitad - 16);
  par(doc, L.address, d.receptor.domicilio, MARGEN + mitad, y + 7, mitad - 16);

  let yi = y + 26;
  if (extras.cuitPaisDesc) {
    yi = par(doc, L.cuitPais, extras.cuitPaisDesc, MARGEN + 8, yi, CONTENIDO - 16) + 2;
  }
  if (d.receptor.nroDoc && d.receptor.nroDoc !== '-') {
    par(doc, L.taxCode, d.receptor.nroDoc, MARGEN + 8, yi, CONTENIDO - 16);
  }
  return y + alto;
}

function cajaMoneda(
  doc: PDFKit.PDFDocument,
  d: DatosFactura,
  L: ReturnType<typeof etiquetas>,
  extras: ExtrasExportacion,
  y: number,
): number {
  const alto = 32;
  marco(doc, y, alto);
  let yi = y + 7;
  yi = par(doc, L.currency, extras.monedaMostrada, MARGEN + 8, yi, CONTENIDO - 16) + 2;
  par(doc, L.receiptDestination, extras.paisNombre ?? d.exportacion?.paisDestino ?? '-', MARGEN + 8, yi, CONTENIDO - 16);
  return y + alto + 8;
}

function cajaPago(doc: PDFKit.PDFDocument, d: DatosFactura, L: ReturnType<typeof etiquetas>, y: number): number {
  const alto = 24;
  marco(doc, y, alto);
  const tercio = CONTENIDO / 3;
  par(doc, L.termsOfPayment, d.condicionVenta || '-', MARGEN + 8, y + 8, tercio - 10);
  par(doc, L.paymentDate, d.vtoPago ? fechaLegible(d.vtoPago) : '-', MARGEN + tercio + 8, y + 8, tercio - 10);
  par(doc, L.incoterms, d.exportacion?.incoterms ?? '', MARGEN + tercio * 2 + 8, y + 8, tercio - 10);
  return y + alto + 6;
}

function tablaItems(
  doc: PDFKit.PDFDocument,
  d: DatosFactura,
  L: ReturnType<typeof etiquetas>,
  extras: ExtrasExportacion,
  y: number,
  fmt: (n: number, d: number) => string,
): void {
  const iso = extras.monedaMostrada.split(' - ')[0] ?? d.moneda;
  const cols = [
    { t: L.item, w: 34, a: 'left' as const },
    { t: L.description, w: 251, a: 'left' as const },
    { t: L.quantity, w: 72, a: 'right' as const },
    { t: `${L.unitPrice} (${iso})`, w: 94, a: 'right' as const },
    { t: `${L.amountPerItem} (${iso})`, w: 88, a: 'right' as const },
  ];

  const altoCabecera = 26;
  doc.rect(MARGEN, y, CONTENIDO, altoCabecera).fillAndStroke('#e6e6e6', '#000');
  doc.fillColor('#000').fontSize(7).font('Helvetica-Bold');
  let x = MARGEN;
  for (const col of cols) {
    doc.text(col.t, x + 4, y + 7, { width: col.w - 8, align: col.a });
    x += col.w;
  }

  let fy = y + altoCabecera;
  for (const [i, it] of d.items.entries()) {
    const nro = String(i + 1).padStart(4, '0');
    const desc = it.codigo ? `${it.codigo} - ${it.descripcion}` : it.descripcion;
    const anchoDesc = (cols[1] as { w: number }).w - 8;
    const alturaDesc = doc.heightOfString(desc, { width: anchoDesc });
    const umedNombre = (it as { umedNombre?: string }).umedNombre;
    const altoFila = Math.max(24, alturaDesc + (umedNombre ? 18 : 10));

    doc.fontSize(7).font('Helvetica-Bold').fillColor('#000').text(nro, MARGEN + 4, fy + 5, { width: 26 });
    doc.font('Helvetica').text(desc, MARGEN + cols[0]!.w + 4, fy + 5, { width: anchoDesc });
    doc.text(fmt(it.cantidad, 6), MARGEN + 285 + 4, fy + 5, { width: cols[2]!.w - 8, align: 'right' });
    doc.text(fmt(it.precioUnitario, 6), MARGEN + 357 + 4, fy + 5, { width: cols[3]!.w - 8, align: 'right' });
    doc.text(fmt(it.totalItem, 2), MARGEN + 451 + 4, fy + 5, { width: cols[4]!.w - 8, align: 'right' });

    // La unidad de medida va debajo de los numeros, como en el formato oficial.
    if (umedNombre) {
      const yU = fy + 5 + alturaDesc + 3;
      const anchoU = 150;
      const xU = MARGEN + 285 + cols[2]!.w - anchoU;
      doc.fontSize(6.5).font('Helvetica').fillColor(GRIS)
        .text(umedNombre, xU, yU, { width: anchoU, align: 'right' });
      doc.font('Helvetica-Bold')
        .text(L.unit, xU - 4, yU, { width: anchoU - doc.widthOfString(umedNombre) - 6, align: 'right' });
    }
    fy += altoFila;
  }

  // El recuadro llega hasta donde arranca el pie: asi queda el bloque vacio del
  // medio que tiene el comprobante oficial.
  const yFinTabla = Math.max(fy, A4_ALTO - MARGEN - 150);
  doc.rect(MARGEN, y, CONTENIDO, yFinTabla - y).lineWidth(LINEA).stroke('#000');

  if (d.observaciones) {
    doc.fontSize(7).font('Helvetica-Bold').fillColor('#000')
      .text(L.observaciones, MARGEN + 8, fy + 6, { width: CONTENIDO - 16, continued: true })
      .font('Helvetica').text(` ${d.observaciones}`);
  }
}

function pie(
  doc: PDFKit.PDFDocument,
  d: DatosFactura,
  L: ReturnType<typeof etiquetas>,
  extras: ExtrasExportacion,
  fmt: (n: number, d: number) => string,
): void {
  const iso = extras.monedaMostrada.split(' - ')[0] ?? d.moneda;
  const yTot = A4_ALTO - MARGEN - 148;

  doc.moveTo(MARGEN, yTot).lineTo(MARGEN + CONTENIDO, yTot).lineWidth(LINEA).stroke('#000');

  // Sin cotizacion informada el campo se omite: imprimir 0,000000 seria afirmar
  // un tipo de cambio que el comprobante autorizado no tiene.
  doc.fontSize(8).font('Helvetica-Bold').fillColor('#000')
    .text(
      d.cotizacion > 0 ? `${L.exchangeRate} ${fmt(d.cotizacion, 6)}` : '',
      MARGEN + 4,
      yTot + 8,
      { width: CONTENIDO / 2 },
    );
  doc.text(`${L.currency} ${extras.monedaMostrada}`, MARGEN + CONTENIDO / 2, yTot + 8, {
    width: CONTENIDO / 2 - 4,
    align: 'right',
  });

  // El importe se alinea a la derecha y la etiqueta termina justo antes: con
  // `continued` y alineacion a la derecha pdfkit encima los dos textos.
  const xTotal = MARGEN + CONTENIDO - 4;
  const importe = fmt(d.impTotal, 2);
  doc.fontSize(11).font('Helvetica-Bold').fillColor('#000')
    .text(importe, xTotal - 120, yTot + 30, { width: 120, align: 'right' });
  doc.fontSize(10)
    .text(L.totalAmount, xTotal - 320, yTot + 31, { width: 180, align: 'right' });
  doc.fontSize(7).font('Helvetica')
    .text(iso, xTotal - 138, yTot + 34, { width: 32 });

  doc.fontSize(9.5).font('Helvetica-Bold')
    .text(`${L.cae} ${d.cae}`, MARGEN, yTot + 58, { width: CONTENIDO - 4, align: 'right' });
  doc.text(`${L.caeVto} ${fechaLegible(d.caeVto)}`, MARGEN, yTot + 72, { width: CONTENIDO - 4, align: 'right' });
}

export const LAYOUT_EXPORTACION = { MARGEN, CONTENIDO, A4_ALTO };
