// Modelos de dominio. Los nombres de campo que viajan a ARCA se mantienen
// exactamente como los define cada manual (WSFEv1 usa PascalCase sin guiones,
// WSFEX usa Snake_Case con mayuscula inicial); los modelos locales usan
// camelCase y la traduccion ocurre en wsfev1.ts / wsfex.ts.

export type Entorno = 'homologacion' | 'produccion';

/**
 * Lo que cambia entre homologacion y produccion.
 *
 * El certificado es distinto por definicion (ARCA emite uno por entorno y el de
 * testing no vale en produccion), y los puntos de venta tambien: en produccion
 * hay que darlos de alta y en homologacion no existen como tales. Mantenerlos
 * separados evita que `--entorno produccion` termine usando el certificado de
 * testing, que fallaba con un error de WSAA dificil de interpretar.
 */
export type ConfigEntorno = {
  /** Ruta al certificado X.509 emitido por ARCA (.crt / .pem) */
  certPath: string;
  /** Ruta a la clave privada RSA que genero el CSR */
  keyPath: string;
  /** Punto de venta habilitado como "Factura Electronica - Web Services" (RECE) */
  ptoVtaFe: number | null;
  /** Punto de venta habilitado como "Comprobantes de Exportacion - Web Services" (FEEWS) */
  ptoVtaFex: number | null;
};

export type Config = {
  /** Entorno por defecto cuando no se pasa --entorno */
  entorno: Entorno;
  // Los datos del emisor son los mismos en los dos entornos: se cargan una vez.
  cuit: string;
  razonSocial: string;
  domicilio: string;
  // Los tres salen impresos en el PDF por exigencia de la RG 1415. No viajan a
  // ningun web service: ARCA ya los tiene de la inscripcion del contribuyente.
  /** "Responsable Inscripto", "Monotributista", "IVA Sujeto Exento"... */
  condicionIva: string;
  ingresosBrutos: string;
  /** aaaammdd */
  inicioActividades: string;
  /** Carpeta donde se guardan los PDF emitidos */
  dirPdf: string;
  entornos: Record<Entorno, ConfigEntorno>;
  defaults: {
    monedaExterior: string;
    idiomaCbte: 1 | 2 | 3;
    umed: number;
  };
};

/** Cliente nacional: receptor de facturas A, B o C. */
export type ClienteNacional = {
  id: string;
  tipo: 'nacional';
  nombre: string;
  /** Codigo de tipo de documento. 80=CUIT, 86=CUIL, 96=DNI, 99=Consumidor final sin identificar */
  docTipo: number;
  docNro: string;
  /** Obligatorio por RG 5616. Ver `arca params cond-iva-receptor` */
  condicionIvaReceptorId: number;
  domicilio?: string;
  email?: string;
  notas?: string;
};

/** Cliente del exterior: receptor de facturas E. */
export type ClienteExterior = {
  id: string;
  tipo: 'exterior';
  nombre: string;
  /** Pais de destino del comprobante. Ver `arca params paises` */
  pais: number;
  /** CUIT pais/contribuyente. Ver `arca params cuit-paises`. Alternativa a idImpositivo */
  cuitPaisCliente?: string;
  /** Clave de identificacion tributaria del comprador (VAT, EIN, etc). Alternativa a cuitPaisCliente */
  idImpositivo?: string;
  /** Obligatorio para WSFEX */
  domicilio: string;
  email?: string;
  notas?: string;
  defaults?: {
    /** 1=Exportacion definitiva de bienes, 2=Servicios, 4=Otros */
    tipoExpo?: 1 | 2 | 4;
    moneda?: string;
    incoterms?: string;
    formaPago?: string;
    idiomaCbte?: 1 | 2 | 3;
  };
};

export type Cliente = ClienteNacional | ClienteExterior;

/** Un item tal como lo carga el usuario, antes de calcular importes. */
export type ItemInput = {
  descripcion: string;
  codigo?: string;
  cantidad: number;
  /** Unidad de medida (solo WSFEX la exige). Ver `arca params umed` */
  umed?: number;
  precioUnitario: number;
  bonificacion?: number;
  /** Id de alicuota de IVA (solo facturas A/B). Ver `arca params iva` */
  ivaId?: number;
};

/** Registro persistido de un comprobante autorizado (o rechazado). */
/**
 * Datos del emisor tal como salieron impresos en un comprobante. La RG 1415 los
 * exige en la representacion impresa pero no viajan a ningun web service: ARCA
 * no los tiene asociados al comprobante, asi que si cambian no hay de donde
 * recuperarlos.
 */
export type EmisorImpreso = {
  razonSocial: string;
  cuit: string;
  domicilio: string;
  condicionIva: string;
  ingresosBrutos: string;
  inicioActividades: string;
};

export type ComprobanteRegistro = {
  /** Clave local unica: ENTORNO-TIPO-PTOVTA-NRO */
  id: string;
  entorno: Entorno;
  servicio: 'wsfev1' | 'wsfex';
  clienteId: string;
  clienteNombre: string;
  cbteTipo: number;
  cbteTipoNombre: string;
  ptoVta: number;
  cbteNro: number;
  fecha: string;
  moneda: string;
  cotizacion: number;
  impTotal: number;
  resultado: 'A' | 'P' | 'R';
  cae: string | null;
  caeVto: string | null;
  observaciones: string[];
  errores: string[];
  emitidoEn: string;
  /**
   * Copia del emisor al momento de emitir, para que volver a generar el PDF no
   * lo imprima con los datos de hoy. Opcional: los comprobantes guardados antes
   * de que esto existiera no la tienen y caen a la configuracion actual.
   */
  emisor?: EmisorImpreso;
  /** Request y response crudos, para respaldo ante inspeccion */
  request: unknown;
  response: unknown;
};

export type TicketAcceso = {
  token: string;
  sign: string;
  expiracion: string;
};
