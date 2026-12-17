import { leerConfig, resolverEntorno, validarEmisor } from '../config.ts';
import { listarComprobantes, buscarCliente, leerCacheParams, guardarCacheParams } from '../store.ts';
import { nombreArchivoFactura } from '../pdf/nombre.ts';
import { generarPdf, type Ejemplar } from '../pdf/factura.ts';
import type { ExtrasExportacion } from '../pdf/exportacion.ts';
import { monedaMostrada } from '../tables.ts';
import { datosDesdeRegistro, emisorDeRegistro } from '../pdf/desdeRegistro.ts';
import * as fex from '../wsfex.ts';
import { c, aviso, exito, error } from '../ui.ts';
import type { Config, ComprobanteRegistro, Entorno } from '../types.ts';
import type { SolicitudFex } from '../wsfex.ts';

/**
 * Resuelve el nombre del pais de destino de una factura E.
 *
 * La tabla se cachea en disco: cambia muy de vez en cuando y no vale la pena
 * una llamada a ARCA por comprobante. Si no se puede obtener, el PDF cae al
 * codigo numerico en vez de fallar: el comprobante ya esta autorizado y el CAE
 * no se pierde por no poder imprimir el nombre de un pais.
 */
async function nombrePais(config: Config, entorno: Entorno, codigo: number): Promise<string | undefined> {
  const METODO = 'FEXGetPARAM_DST_pais';
  try {
    let filas = leerCacheParams(entorno, METODO);
    if (!filas) {
      filas = await fex.tablaParametros({ config, entorno }, METODO);
      if (filas.length > 0) guardarCacheParams(entorno, METODO, filas);
    }
    const fila = filas.find((f) => Number(f['DST_Codigo'] ?? f['Codigo'] ?? f['codigo']) === codigo);
    if (!fila) return undefined;
    const nombre = fila['DST_Ds'] ?? fila['Ds'] ?? fila['Descripcion'];
    return nombre ? String(nombre) : undefined;
  } catch {
    return undefined;
  }
}

/** Una fila de una tabla de WSFEX, buscada por codigo y cacheada en disco. */
async function filaParam(
  config: Config,
  entorno: Entorno,
  metodo: string,
  coincide: (f: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown> | undefined> {
  try {
    let filas = leerCacheParams(entorno, metodo);
    if (!filas) {
      filas = await fex.tablaParametros({ config, entorno }, metodo);
      if (filas.length > 0) guardarCacheParams(entorno, metodo, filas);
    }
    return filas.find(coincide);
  } catch {
    return undefined;
  }
}

/** Nombres de las unidades de medida de WSFEX, cacheados igual que los paises. */
async function tablaUmed(config: Config, entorno: Entorno): Promise<Map<number, string>> {
  const METODO = 'FEXGetPARAM_UMed';
  const mapa = new Map<number, string>();
  try {
    let filas = leerCacheParams(entorno, METODO);
    if (!filas) {
      filas = await fex.tablaParametros({ config, entorno }, METODO);
      if (filas.length > 0) guardarCacheParams(entorno, METODO, filas);
    }
    for (const f of filas) {
      const id = Number(f['Umed_Id'] ?? f['Id'] ?? f['id']);
      const ds = f['Umed_Ds'] ?? f['Ds'] ?? f['Descripcion'];
      if (Number.isFinite(id) && ds) mapa.set(id, String(ds).toLowerCase());
    }
  } catch {
    // Sin la tabla se imprime el codigo, que es lo que habia antes.
  }
  return mapa;
}

/**
 * Nombre del archivo para un comprobante.
 *
 * El formato pedido es Factura_<fecha>_<cliente>.pdf, pero dos facturas al
 * mismo cliente el mismo dia colisionan. En ese caso, y solo en ese, se agrega
 * el numero de comprobante. La decision se toma mirando el historial y no si el
 * archivo existe: asi regenerar el PDF de una factura pisa el suyo en vez de ir
 * dejando copias con sufijo.
 */
function nombreArchivoDe(reg: ComprobanteRegistro, entorno: Entorno): string {
  const base = nombreArchivoFactura(reg.fecha, reg.clienteNombre);
  const colisiona = listarComprobantes(entorno).some(
    (otro) => otro.id !== reg.id && nombreArchivoFactura(otro.fecha, otro.clienteNombre) === base,
  );
  if (!colisiona) return base;
  const sufijo = `${String(reg.ptoVta).padStart(5, '0')}-${String(reg.cbteNro).padStart(8, '0')}`;
  return base.replace(/\.pdf$/, `_${sufijo}.pdf`);
}

/** Genera el PDF de un comprobante ya autorizado. Devuelve la ruta. */
export async function pdfDeComprobante(
  config: Config,
  entorno: Entorno,
  reg: ComprobanteRegistro,
  opciones: { dirSalida?: string; ejemplares?: Ejemplar[] } = {},
): Promise<string> {
  const faltantes: string[] = [];
  if (!config.condicionIva) faltantes.push('condición frente al IVA del emisor');
  if (!config.ingresosBrutos) faltantes.push('Ingresos Brutos');
  if (!config.inicioActividades) faltantes.push('fecha de inicio de actividades');
  if (!config.domicilio) faltantes.push('domicilio comercial');
  if (faltantes.length > 0) {
    aviso(
      `El PDF sale sin ${faltantes.join(', ')}. La RG 1415 los exige en la representación impresa; ` +
        `cargalos con \`arca setup\` y volvé a generarlo con \`arca pdf ${reg.id}\`.`,
    );
  }

  let paisNombre: string | undefined;
  let umed: Map<number, string> | undefined;
  let exportacion: ExtrasExportacion | undefined;

  if (reg.servicio === 'wsfex') {
    const s = reg.request as SolicitudFex;
    const [pais, unidades, filaMon, filaCuitPais] = await Promise.all([
      nombrePais(config, entorno, s.dstCmp),
      tablaUmed(config, entorno),
      filaParam(config, entorno, 'FEXGetPARAM_MON', (f) => String(f['Mon_Id'] ?? '').trim() === reg.moneda),
      s.cuitPaisCliente
        ? filaParam(config, entorno, 'FEXGetPARAM_DST_CUIT', (f) =>
            String(f['DST_CUIT'] ?? f['Cuit'] ?? '').trim() === s.cuitPaisCliente)
        : Promise.resolve(undefined),
    ]);
    paisNombre = pais;
    umed = unidades;
    exportacion = {
      // Se muestra como lo hace ARCA: "USD - Dolar Estadounidense".
      monedaMostrada: monedaMostrada(reg.moneda, filaMon ? String(filaMon['Mon_Ds'] ?? '').trim() : undefined),
      cuitPaisDesc: filaCuitPais
        ? `${s.cuitPaisCliente} (${String(filaCuitPais['DST_Ds'] ?? filaCuitPais['Ds'] ?? '').trim()})`
        : s.cuitPaisCliente,
      paisNombre: pais,
    };
  }

  // Los nombres de unidad salen de la tabla de WSFEX, que es la unica que los
  // publica: WSFEv1 no maneja unidades de medida. Para un comprobante nacional
  // igual hacen falta, porque el impreso las lleva. Si la tabla no esta a mano
  // el mapa viene vacio y se imprime el codigo.
  if (!umed) umed = await tablaUmed(config, entorno);

  // Los comprobantes viejos no guardaron el emisor: para esos no queda otra que
  // la configuracion actual, que puede haber cambiado desde que se emitieron.
  if (!reg.emisor) {
    console.log(c.dim('  Este comprobante no guardo los datos del emisor: se usan los actuales.'));
  }
  const emisor = emisorDeRegistro(reg, config);
  const datos = datosDesdeRegistro(reg, buscarCliente(reg.clienteId), emisor, { paisNombre, umed });
  return generarPdf(datos, {
    dirSalida: opciones.dirSalida ?? config.dirPdf,
    nombreCliente: reg.clienteNombre,
    nombreArchivo: nombreArchivoDe(reg, entorno),
    ejemplares: opciones.ejemplares,
    exportacion,
  });
}

/** `arca pdf <id>`: regenera el PDF de un comprobante del historial. */
export async function cmdPdf(
  id: string | undefined,
  opciones: { entorno?: string; salida?: string; soloOriginal?: boolean } = {},
): Promise<void> {
  const config = leerConfig();
  const entorno = resolverEntorno(config, opciones.entorno);
  validarEmisor(config, entorno);

  const regs = listarComprobantes(entorno);
  if (regs.length === 0) {
    error(`No hay comprobantes emitidos en ${entorno}.`);
    process.exitCode = 1;
    return;
  }

  const elegidos = id
    ? regs.filter(
        (r) =>
          r.id === id ||
          `${r.ptoVta}-${r.cbteNro}` === id ||
          String(r.cbteNro) === id ||
          r.clienteId === id,
      )
    : // Sin argumento, el ultimo emitido.
      [[...regs].sort((a, b) => b.emitidoEn.localeCompare(a.emitidoEn))[0] as ComprobanteRegistro];

  if (elegidos.length === 0) {
    error(`No encontré el comprobante "${id}" en ${entorno}. Ver \`arca comprobantes list\`.`);
    process.exitCode = 1;
    return;
  }

  for (const reg of elegidos) {
    const ruta = await pdfDeComprobante(config, entorno, reg, {
      dirSalida: opciones.salida,
      ejemplares: opciones.soloOriginal ? ['ORIGINAL'] : undefined,
    });
    exito(`${reg.cbteTipoNombre} ${String(reg.ptoVta).padStart(5, '0')}-${String(reg.cbteNro).padStart(8, '0')}`);
    console.log(`  ${c.bold(ruta)}`);
  }
}
