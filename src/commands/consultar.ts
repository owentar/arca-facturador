import { configDe, leerConfig, resolverEntorno, validarEmisor } from '../config.ts';
import { listarComprobantes } from '../store.ts';
import { TABLAS_PARAM, TIPOS_CBTE, tipoCbtePorCodigo } from '../tables.ts';
import * as fev1 from '../wsfev1.ts';
import * as fex from '../wsfex.ts';
import * as padron from '../padron.ts';
import { obtenerTicket } from '../wsaa.ts';
import { c, titulo, campo, exito, error, aviso, tabla, fechaLegible, importe, etiquetaEntorno, resumirError } from '../ui.ts';

/** Chequeo integral: conectividad, ticket, puntos de venta y ultimos numeros. */
export async function cmdEstado(opciones: { entorno?: string; forzarTicket?: boolean } = {}): Promise<void> {
  const config = leerConfig();
  const entorno = resolverEntorno(config, opciones.entorno);

  const ent = configDe(config, entorno);
  titulo(`Estado — ${config.razonSocial || '(sin razon social)'}  ${etiquetaEntorno(entorno)}`);
  campo('CUIT', config.cuit || '(sin configurar)');
  campo('Certificado', ent.certPath || `(sin configurar para ${entorno})`);
  campo('Pto vta A/B/C', ent.ptoVtaFe ?? '(sin configurar)');
  campo('Pto vta E', ent.ptoVtaFex ?? '(sin configurar)');

  titulo('Servicios');
  const ctxFe: fev1.Contexto = { config, entorno };
  const ctxFex: fex.Contexto = { config, entorno };

  for (const [nombre, fn] of [
    ['WSFEv1 (A/B/C)', () => fev1.dummy(ctxFe)],
    ['WSFEX  (E)', () => fex.dummy(ctxFex)],
    ['Padrón', () => padron.dummy({ config, entorno })],
  ] as const) {
    try {
      const d = await fn();
      const sano = d.appServer === 'OK' && d.dbServer === 'OK' && d.authServer === 'OK';
      const linea = `app=${d.appServer} db=${d.dbServer} auth=${d.authServer}`;
      console.log(`  ${sano ? c.verde('✓') : c.amarillo('!')} ${nombre.padEnd(16)} ${linea}`);
    } catch (e) {
      console.log(`  ${c.rojo('✗')} ${nombre.padEnd(16)} ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  try {
    validarEmisor(config, entorno);
  } catch (e) {
    aviso(e instanceof Error ? e.message : String(e));
    return;
  }

  titulo('Ticket de acceso (WSAA)');
  for (const servicio of ['wsfev1', 'wsfex', 'padron'] as const) {
    try {
      const t = await obtenerTicket(config, entorno, servicio, { forzar: opciones.forzarTicket });
      console.log(`  ${c.verde('✓')} ${servicio.padEnd(8)} vence ${t.expiracion}`);
    } catch (e) {
      console.log(`  ${c.rojo('✗')} ${servicio.padEnd(8)} ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  titulo('Puntos de venta habilitados');
  try {
    const filas = await fev1.tablaParametros(ctxFe, 'FEParamGetPtosVenta');
    console.log(c.dim('  WSFEv1 (A/B/C):'));
    tabla(filas as Record<string, unknown>[]);
  } catch (e) {
    console.log(`  ${c.dim('WSFEv1:')} ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    const filas = await fex.tablaParametros(ctxFex, 'FEXGetPARAM_PtoVenta');
    console.log(c.dim('\n  WSFEX (E):'));
    tabla(filas as Record<string, unknown>[]);
  } catch (e) {
    console.log(`  ${c.dim('WSFEX:')} ${e instanceof Error ? e.message : String(e)}`);
  }

  titulo('Ultimo comprobante autorizado');
  if (ent.ptoVtaFe) {
    for (const clave of ['A', 'B', 'C'] as const) {
      try {
        const n = await fev1.ultimoAutorizado(ctxFe, ent.ptoVtaFe, TIPOS_CBTE[clave].codigo);
        campo(TIPOS_CBTE[clave].nombre, `${String(ent.ptoVtaFe).padStart(5, '0')}-${String(n).padStart(8, '0')}`);
      } catch (e) {
        campo(TIPOS_CBTE[clave].nombre, c.dim(resumirError(e)));
      }
    }
  }
  if (ent.ptoVtaFex) {
    try {
      const r = await fex.ultimoComprobante(ctxFex, ent.ptoVtaFex, TIPOS_CBTE.E.codigo);
      campo(TIPOS_CBTE.E.nombre, `${String(ent.ptoVtaFex).padStart(5, '0')}-${String(r.nro).padStart(8, '0')}`);
    } catch (e) {
      campo(TIPOS_CBTE.E.nombre, c.dim(resumirError(e)));
    }
  }
}

/** Imprime una tabla de parametros de ARCA. */
export async function cmdParams(clave: string | undefined, opciones: { entorno?: string } = {}): Promise<void> {
  // Listar las tablas disponibles no habla con ARCA, asi que no exige certificado.
  if (!clave) {
    titulo('Tablas disponibles');
    tabla(
      Object.entries(TABLAS_PARAM).map(([k, v]) => ({
        tabla: k,
        servicio: v.servicio,
        metodo: v.metodo,
        descripcion: v.descripcion,
      })),
      ['tabla', 'servicio', 'metodo', 'descripcion'],
    );
    console.log(c.dim('\n  Uso: arca params <tabla>'));
    return;
  }

  const config = leerConfig();
  const entorno = resolverEntorno(config, opciones.entorno);
  validarEmisor(config, entorno);

  const def = TABLAS_PARAM[clave];
  if (!def) {
    error(`No conozco la tabla "${clave}". Corre \`arca params\` sin argumentos para ver la lista.`);
    process.exitCode = 1;
    return;
  }

  titulo(`${def.descripcion}  ${c.dim(`(${def.metodo})`)}`);
  const filas =
    def.servicio === 'wsfev1'
      ? await fev1.tablaParametros({ config, entorno }, def.metodo)
      : await fex.tablaParametros({ config, entorno }, def.metodo);
  tabla(filas as Record<string, unknown>[]);
  console.log(c.dim(`\n  ${filas.length} fila(s).`));
}

/** Cotizacion de una moneda segun ARCA. */
export async function cmdCotizacion(
  moneda: string,
  opciones: { entorno?: string; fecha?: string; expo?: boolean } = {},
): Promise<void> {
  const config = leerConfig();
  const entorno = resolverEntorno(config, opciones.entorno);
  validarEmisor(config, entorno);
  const mon = moneda.trim().toUpperCase();

  if (opciones.expo) {
    const ctz = await fex.cotizacion({ config, entorno }, mon, opciones.fecha);
    exito(`${mon}: ${ctz}  ${c.dim('(base aduanera, WSFEX — valor orientativo)')}`);
  } else {
    const ctz = await fev1.cotizacion({ config, entorno }, mon, opciones.fecha);
    exito(`${mon}: ${ctz}  ${c.dim('(WSFEv1)')}`);
  }
}

/** Historial local de comprobantes emitidos. */
export function cmdComprobantesListar(opciones: { entorno?: string; cliente?: string; limite?: string } = {}): void {
  const config = leerConfig();
  const entorno = resolverEntorno(config, opciones.entorno);
  let regs = listarComprobantes(entorno);
  if (opciones.cliente) {
    regs = regs.filter((r) => r.clienteId === opciones.cliente || r.clienteNombre.toLowerCase().includes(opciones.cliente!.toLowerCase()));
  }
  regs.sort((a, b) => b.emitidoEn.localeCompare(a.emitidoEn));
  const limite = opciones.limite ? Number(opciones.limite) : 30;
  const mostrados = regs.slice(0, limite);

  titulo(`Comprobantes emitidos — ${entorno} (${regs.length})`);
  tabla(
    mostrados.map((r) => ({
      comprobante: `${tipoCbtePorCodigo(r.cbteTipo)?.clave ?? r.cbteTipo} ${String(r.ptoVta).padStart(5, '0')}-${String(r.cbteNro).padStart(8, '0')}`,
      fecha: fechaLegible(r.fecha),
      cliente: r.clienteNombre.slice(0, 28),
      total: importe(r.impTotal, r.moneda),
      cae: r.cae ?? '-',
      vto: r.caeVto ? fechaLegible(r.caeVto) : '-',
    })),
  );
  if (regs.length > mostrados.length) {
    console.log(c.dim(`\n  Mostrando ${mostrados.length} de ${regs.length}. Usá --limite para ver mas.`));
  }
}

export function cmdComprobanteVer(id: string, opciones: { entorno?: string; json?: boolean } = {}): void {
  const config = leerConfig();
  const entorno = resolverEntorno(config, opciones.entorno);
  const regs = listarComprobantes(entorno);
  const reg =
    regs.find((r) => r.id === id) ??
    regs.find((r) => `${r.ptoVta}-${r.cbteNro}` === id) ??
    regs.find((r) => String(r.cbteNro) === id);

  if (!reg) {
    error(`No encontre el comprobante "${id}" en ${entorno}.`);
    process.exitCode = 1;
    return;
  }

  if (opciones.json) {
    console.log(JSON.stringify(reg, null, 2));
    return;
  }

  titulo(`${reg.cbteTipoNombre} ${String(reg.ptoVta).padStart(5, '0')}-${String(reg.cbteNro).padStart(8, '0')}`);
  campo('Cliente', `${reg.clienteNombre} (${reg.clienteId})`);
  campo('Fecha', fechaLegible(reg.fecha));
  campo('Moneda', `${reg.moneda} @ ${reg.cotizacion}`);
  campo('Total', importe(reg.impTotal, reg.moneda));
  campo('CAE', reg.cae ?? '-');
  campo('Vencimiento CAE', reg.caeVto ? fechaLegible(reg.caeVto) : '-');
  campo('Resultado', reg.resultado);
  campo('Emitido', new Date(reg.emitidoEn).toLocaleString('es-AR'));
  campo('Entorno', reg.entorno);
  if (reg.observaciones.length > 0) {
    console.log(`\n  ${c.amarillo('Observaciones:')}`);
    for (const o of reg.observaciones) console.log(`    - ${o}`);
  }
  console.log(c.dim(`\n  Request y respuesta completos: arca comprobantes show ${reg.id} --json`));
}

/** Consulta a ARCA un comprobante ya autorizado (no al historial local). */
export async function cmdConsultarEnArca(
  opciones: { tipo: string; ptoVta: string; nro: string; entorno?: string },
): Promise<void> {
  const config = leerConfig();
  const entorno = resolverEntorno(config, opciones.entorno);
  validarEmisor(config, entorno);

  const clave = opciones.tipo.trim().toUpperCase() as keyof typeof TIPOS_CBTE;
  const def = TIPOS_CBTE[clave];
  if (!def) throw new Error(`Tipo invalido: "${opciones.tipo}". Valores: A, B, C, E, NDE, NCE.`);

  const ptoVta = Number(opciones.ptoVta);
  const nro = Number(opciones.nro);

  titulo(`${def.nombre} ${String(ptoVta).padStart(5, '0')}-${String(nro).padStart(8, '0')} segun ARCA`);

  if (def.servicio === 'wsfev1') {
    const r = await fev1.consultarComprobante({ config, entorno }, ptoVta, def.codigo, nro);
    for (const [k, v] of Object.entries(r)) {
      if (typeof v === 'object') continue;
      campo(k, String(v));
    }
  } else {
    const r = await fex.consultarComprobante({ config, entorno }, ptoVta, def.codigo, nro);
    for (const [k, v] of Object.entries(r)) {
      if (v !== null && typeof v === 'object') continue;
      campo(k, String(v));
    }
  }
}
