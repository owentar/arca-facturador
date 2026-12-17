import { redondear } from '../num.ts';

// Codigo QR de los comprobantes (RG 4892/2020).
// Especificacion: https://www.afip.gob.ar/fe/qr/documentos/QRespecificaciones.pdf

const URL_QR = 'https://www.arca.gob.ar/fe/qr/';

export type DatosQr = {
  /** yyyymmdd (se convierte a RFC3339 full-date para el payload) */
  fecha: string;
  cuit: string;
  ptoVta: number;
  tipoCmp: number;
  nroCmp: number;
  importe: number;
  moneda: string;
  ctz: number;
  /** Solo si corresponde: la factura E no identifica al receptor por documento */
  tipoDocRec?: number;
  nroDocRec?: string;
  /** "E" para CAE, "A" para CAEA */
  tipoCodAut?: 'E' | 'A';
  cae: string;
};

/**
 * Arma el JSON del QR.
 *
 * El orden de las claves sigue el de la especificacion. Los numericos van como
 * numero y no como string: asi esta en el ejemplo oficial, y los lectores que
 * validan tipos rechazan un importe entrecomillado.
 */
export function payloadQr(d: DatosQr): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    ver: 1,
    // El QR usa RFC3339 (aaaa-mm-dd), no el aaaammdd de los web services.
    fecha: `${d.fecha.slice(0, 4)}-${d.fecha.slice(4, 6)}-${d.fecha.slice(6, 8)}`,
    cuit: Number(d.cuit),
    ptoVta: d.ptoVta,
    tipoCmp: d.tipoCmp,
    nroCmp: d.nroCmp,
    importe: redondear(d.importe, 2),
    moneda: d.moneda,
    ctz: redondear(d.ctz, 6),
  };

  // "DE CORRESPONDER": se omiten cuando no hay documento del receptor.
  if (d.tipoDocRec !== undefined && d.nroDocRec) {
    payload['tipoDocRec'] = d.tipoDocRec;
    payload['nroDocRec'] = Number(d.nroDocRec);
  }

  payload['tipoCodAut'] = d.tipoCodAut ?? 'E';
  payload['codAut'] = Number(d.cae);
  return payload;
}

/** El texto que se codifica en el QR: {URL}?p={JSON en base64}. */
export function textoQr(d: DatosQr): string {
  const json = JSON.stringify(payloadQr(d));
  return `${URL_QR}?p=${Buffer.from(json, 'utf8').toString('base64')}`;
}
