import { input, select, confirm, number } from '@inquirer/prompts';
import { configDe, leerConfig, resolverEntorno, validarEmisor } from '../config.ts';
import { buscarCliente, guardarComprobante, listarClientes, guardarUltimoIdLocal } from '../store.ts';
import { ALICUOTAS_IVA, CONCEPTOS, formaPagoSugerida, IDIOMAS, TIPOS_CBTE, TIPOS_EXPO, tipoCbtePorCodigo } from '../tables.ts';
import { calcularTotalesFe, calcularTotalesFex, type ModoPrecio } from '../calculo.ts';
import { parsearImporte } from '../num.ts';
import { ultimaSolicitud, defaultsFe, defaultsFex, describirOrigen } from '../historial.ts';
import * as fev1 from '../wsfev1.ts';
import * as fex from '../wsfex.ts';
import { c, titulo, campo, exito, aviso, tabla, hoyArca, fechaLegible, normalizarFecha, importe, formatearCtz, textoCtzEditable, etiquetaEntorno } from '../ui.ts';
import { pdfDeComprobante } from './pdf.ts';
import { emisorDesdeConfig } from '../pdf/desdeRegistro.ts';
import type { Cliente, ClienteExterior, ClienteNacional, ComprobanteRegistro, Entorno, ItemInput } from '../types.ts';

export type OpcionesEmitir = {
  cliente?: string;
  tipo?: string;
  entorno?: string;
  ptoVta?: string;
  fecha?: string;
  si?: boolean;
};

export async function cmdEmitir(opciones: OpcionesEmitir): Promise<void> {
  const config = leerConfig();
  const entorno = resolverEntorno(config, opciones.entorno);
  validarEmisor(config, entorno);

  console.log(`\nEmisor: ${c.bold(config.razonSocial)} (CUIT ${config.cuit})  ${etiquetaEntorno(entorno)}`);

  const cliente = await elegirCliente(opciones.cliente);
  const tipo = await elegirTipo(cliente, opciones.tipo);

  if (tipo === 'E') {
    await emitirE(config, entorno, cliente as ClienteExterior, opciones);
  } else {
    await emitirABC(config, entorno, cliente as ClienteNacional, tipo, opciones);
  }
}

async function elegirCliente(ref?: string): Promise<Cliente> {
  if (ref) {
    const cl = buscarCliente(ref);
    if (!cl) throw new Error(`No encontre el cliente "${ref}". Ver \`arca cliente list\`.`);
    return cl;
  }
  const clientes = listarClientes();
  if (clientes.length === 0) {
    throw new Error('No hay clientes cargados todavia. Corre `arca cliente add`.');
  }
  return select<Cliente>({
    message: 'Cliente',
    choices: clientes.map((cl) => ({
      name: `${cl.nombre}  ${c.dim(`(${cl.id}, ${cl.tipo})`)}`,
      value: cl,
    })),
  });
}

async function elegirTipo(cliente: Cliente, ref?: string): Promise<'A' | 'B' | 'C' | 'E'> {
  if (ref) {
    const t = ref.trim().toUpperCase();
    if (t !== 'A' && t !== 'B' && t !== 'C' && t !== 'E') {
      throw new Error(`Tipo de comprobante invalido: "${ref}". Valores: A, B, C, E.`);
    }
    if (cliente.tipo === 'exterior' && t !== 'E') {
      throw new Error(`"${cliente.nombre}" es un cliente del exterior: solo se le puede emitir factura E.`);
    }
    if (cliente.tipo === 'nacional' && t === 'E') {
      throw new Error(`"${cliente.nombre}" es un cliente nacional: la factura E es para clientes del exterior.`);
    }
    return t;
  }

  if (cliente.tipo === 'exterior') return 'E';

  return select<'A' | 'B' | 'C'>({
    message: 'Tipo de comprobante',
    choices: [
      { name: 'A — emisor Responsable Inscripto, receptor Responsable Inscripto', value: 'A' },
      { name: 'B — emisor Responsable Inscripto, receptor consumidor final / exento / monotributo', value: 'B' },
      { name: 'C — emisor Monotributista o Exento', value: 'C' },
    ],
  });
}

// --- Carga de items -------------------------------------------------------

async function cargarItems(opciones: {
  conIva: boolean;
  conUmed: boolean;
  previos?: ItemInput[];
}): Promise<ItemInput[]> {
  titulo('Items');

  // Si hay una factura anterior al mismo cliente, lo habitual es que los items
  // se repitan tal cual: un servicio mensual, un abono. Se ofrecen primero.
  const previos = opciones.previos ?? [];
  if (previos.length > 0) {
    tabla(
      previos.map((it) => ({
        descripcion: it.descripcion.slice(0, 44),
        cant: it.cantidad,
        'precio u.': importe(it.precioUnitario),
        total: importe(it.cantidad * it.precioUnitario - (it.bonificacion ?? 0)),
      })),
    );
    const que = await select<'igual' | 'ajustar' | 'cero'>({
      message: 'Items de la factura anterior',
      default: 'igual',
      choices: [
        { name: 'Usarlos tal cual', value: 'igual' },
        { name: 'Usarlos pero revisar cada uno', value: 'ajustar' },
        { name: 'Cargar de cero', value: 'cero' },
      ],
    });
    if (que === 'igual') return previos.map((it) => ({ ...it }));
    if (que === 'ajustar') return ajustarItems(previos, opciones);
  }

  const items: ItemInput[] = [];

  for (;;) {
    const descripcion = await input({
      message: `Item ${items.length + 1} — descripcion ${items.length > 0 ? c.dim('(vacio para terminar)') : ''}`,
      validate: (v) => (items.length > 0 || v.trim().length > 0 ? true : 'El comprobante necesita al menos un item'),
    });
    if (descripcion.trim() === '') break;
    items.push(await cargarUnItem(descripcion.trim(), opciones));
    console.log(c.dim(`  → ${items.length} item(s) cargado(s)`));
  }

  return items;
}

/** Valida un importe tipeado, con el mensaje del parser si no entra. */
function validarImporte(v: string): true | string {
  try {
    return parsearImporte(v) >= 0 ? true : 'No puede ser negativo';
  } catch (e) {
    return e instanceof Error ? e.message : 'Importe invalido';
  }
}

/** Pide cantidad, precio, unidad y alicuota para una descripcion ya elegida. */
async function cargarUnItem(
  descripcion: string,
  opciones: { conIva: boolean; conUmed: boolean },
  previo?: ItemInput,
): Promise<ItemInput> {
  // `step` vale 1 por defecto y `min` actua como origen de los pasos, asi que
  // un min fraccionario deja valido solo 0.000001, 1.000001, ... y rechaza el 1
  // con "Value must be a multiple of 1". Las cantidades admiten 6 decimales
  // (Pro_qty es N12,6): el paso tiene que ser libre y el rango lo controla la
  // validacion.
  const cantidad = await number({
    message: 'Cantidad',
    default: previo?.cantidad ?? 1,
    step: 'any',
    validate: (v) => (v !== undefined && v > 0 ? true : 'Tiene que ser mayor a cero'),
  });

  const precioTexto = await input({
    message: opciones.conIva ? 'Precio unitario' : 'Precio unitario (sin IVA)',
    default: previo ? String(previo.precioUnitario) : undefined,
    validate: validarImporte,
  });

  const item: ItemInput = {
    ...previo,
    descripcion,
    cantidad: cantidad ?? 1,
    precioUnitario: parsearImporte(precioTexto),
  };

  if (opciones.conUmed) {
    const umed = await number({
      message: 'Unidad de medida (7 = unidades; `arca params umed`)',
      default: previo?.umed ?? 7,
      min: 0,
      validate: (v) => (v !== undefined && Number.isInteger(v) ? true : 'Es un codigo entero'),
    });
    item.umed = umed ?? 7;
  }

  if (opciones.conIva) {
    item.ivaId = await select<number>({
      message: 'Alicuota de IVA',
      default: previo?.ivaId ?? 5,
      choices: ALICUOTAS_IVA.map((a) => ({ name: `${a.desc}  ${c.dim(`(id ${a.id})`)}`, value: a.id })),
    });
  }

  return item;
}

/** Recorre los items anteriores dejando cambiar lo que haga falta. */
async function ajustarItems(
  previos: ItemInput[],
  opciones: { conIva: boolean; conUmed: boolean },
): Promise<ItemInput[]> {
  const items: ItemInput[] = [];

  for (const [i, prev] of previos.entries()) {
    console.log(c.dim(`\n  Item ${i + 1} de ${previos.length}`));
    const descripcion = await input({
      message: `Descripcion ${c.dim('(vacio para quitarlo)')}`,
      default: prev.descripcion,
    });
    if (descripcion.trim() === '') {
      console.log(c.dim('  (quitado)'));
      continue;
    }
    items.push(await cargarUnItem(descripcion.trim(), opciones, prev));
  }

  // Se pueden sumar items nuevos a los que venian de antes.
  for (;;) {
    const descripcion = await input({
      message: `Item ${items.length + 1} — descripcion ${c.dim('(vacio para terminar)')}`,
      validate: (v) => (items.length > 0 || v.trim().length > 0 ? true : 'El comprobante necesita al menos un item'),
    });
    if (descripcion.trim() === '') break;
    items.push(await cargarUnItem(descripcion.trim(), opciones));
  }

  return items;
}

// --- Facturas A / B / C ---------------------------------------------------

async function emitirABC(
  config: ReturnType<typeof leerConfig>,
  entorno: Entorno,
  cliente: ClienteNacional,
  tipo: 'A' | 'B' | 'C',
  opciones: OpcionesEmitir,
): Promise<void> {
  const ctx: fev1.Contexto = { config, entorno };
  const def = TIPOS_CBTE[tipo];

  const ptoVta = Number(opciones.ptoVta ?? configDe(config, entorno).ptoVtaFe ?? 0);
  if (!ptoVta) {
    throw new Error(
      `No hay punto de venta de facturas A/B/C configurado para ${entorno}.\n` +
        'Configuralo con `arca setup`, o pasalo con --pto-vta. Para ver los habilitados: `arca params ptos-venta`.',
    );
  }

  const anterior = ultimaSolicitud(cliente.id, def.codigo, entorno);
  const prev = anterior ? defaultsFe(anterior.registro) : undefined;
  if (anterior) {
    console.log(
      c.dim(`  Se toman los datos de ${describirOrigen(anterior.registro, anterior.deOtroEntorno)}.`),
    );
  }

  const concepto = await select<1 | 2 | 3>({
    message: 'Concepto',
    default: prev?.concepto ?? 1,
    choices: CONCEPTOS.map((x) => ({ name: `${x.id} — ${x.desc}`, value: x.id as 1 | 2 | 3 })),
  });

  const fecha = opciones.fecha ? normalizarFecha(opciones.fecha) : hoyArca();

  let fchServDesde: string | undefined;
  let fchServHasta: string | undefined;
  let fchVtoPago: string | undefined;
  if (concepto !== 1) {
    // Para servicios, ARCA exige el periodo facturado y el vencimiento de pago.
    const desde = await input({ message: 'Periodo facturado — desde', default: fechaLegible(fecha) });
    const hasta = await input({ message: 'Periodo facturado — hasta', default: fechaLegible(fecha) });
    const vto = await input({ message: 'Vencimiento de pago', default: fechaLegible(fecha) });
    fchServDesde = normalizarFecha(desde);
    fchServHasta = normalizarFecha(hasta);
    fchVtoPago = normalizarFecha(vto);
  }

  const esC = tipo === 'C';
  let modo: ModoPrecio = 'neto';
  if (!esC) {
    modo = await select<ModoPrecio>({
      message: 'Los precios que vas a cargar...',
      default: prev?.modo ?? (tipo === 'B' ? 'final' : 'neto'),
      choices: [
        { name: 'No incluyen IVA (se suma aparte)', value: 'neto' },
        { name: 'Ya incluyen IVA (se desglosa)', value: 'final' },
      ],
    });
  }

  // La unidad no viaja a WSFEv1 (solo manda totales), pero la representacion
  // impresa de la RG 1415 la lleva, y asi la imprime el propio RCEL de ARCA.
  const items = await cargarItems({ conIva: !esC, conUmed: true, previos: prev?.items });
  const totales = calcularTotalesFe(items, { cbteTipo: def.codigo, modo });

  const siguiente = (await fev1.ultimoAutorizado(ctx, ptoVta, def.codigo)) + 1;

  // --- Resumen y confirmacion -------------------------------------------
  titulo('Resumen');
  // El emisor va en el resumen y no solo en el encabezado: con mas de un perfil
  // configurado, el CUIT equivocado es el error mas caro de esta pantalla.
  campo('Emisor', `${config.razonSocial} (CUIT ${config.cuit})`);
  campo('Comprobante', `${def.nombre}  ${String(ptoVta).padStart(5, '0')}-${String(siguiente).padStart(8, '0')}`);
  campo('Fecha', fechaLegible(fecha));
  campo('Cliente', `${cliente.nombre} — ${cliente.docNro}`);
  campo('Condicion IVA', String(cliente.condicionIvaReceptorId));
  if (fchServDesde) campo('Periodo', `${fechaLegible(fchServDesde)} a ${fechaLegible(fchServHasta!)}`);
  console.log();
  tabla(
    totales.items.map((it) => ({
      descripcion: it.descripcion.slice(0, 40),
      cant: it.cantidad,
      'precio u.': importe(it.precioUnitario),
      neto: importe(it.neto),
      iva: esC ? '-' : importe(it.iva),
      total: importe(it.neto + it.iva),
    })),
  );
  console.log();
  campo('Neto', importe(totales.impNeto));
  if (!esC) campo('IVA', importe(totales.impIVA));
  if (totales.impTrib > 0) campo('Tributos', importe(totales.impTrib));
  campo('TOTAL', c.bold(importe(totales.impTotal, 'ARS')));

  if (entorno === 'produccion') {
    console.log(`\n${c.rojo(c.bold('Esto emite un comprobante FISCAL REAL en produccion.'))}`);
  }
  const ok = opciones.si || (await confirm({ message: 'Solicitar CAE?', default: entorno !== 'produccion' }));
  if (!ok) {
    console.log('Cancelado. No se envio nada a ARCA.');
    return;
  }

  const solicitud: fev1.SolicitudFe = {
    cbteTipo: def.codigo,
    ptoVta,
    cbteNro: siguiente,
    concepto,
    docTipo: cliente.docTipo,
    docNro: cliente.docNro,
    condicionIvaReceptorId: cliente.condicionIvaReceptorId,
    fecha,
    fchServDesde,
    fchServHasta,
    fchVtoPago,
    monId: 'PES',
    monCotiz: 1,
    totales,
  };

  const res = await fev1.solicitarCae(ctx, solicitud);

  const registro: ComprobanteRegistro = {
    id: `${entorno}-${def.codigo}-${ptoVta}-${res.cbteNro}`,
    entorno,
    servicio: 'wsfev1',
    clienteId: cliente.id,
    clienteNombre: cliente.nombre,
    cbteTipo: def.codigo,
    cbteTipoNombre: def.nombre,
    ptoVta,
    cbteNro: res.cbteNro,
    fecha,
    moneda: 'PES',
    cotizacion: 1,
    impTotal: totales.impTotal,
    resultado: res.resultado,
    cae: res.cae,
    caeVto: res.caeVto,
    observaciones: res.observaciones.map((o) => `[${o.codigo}] ${o.mensaje}`),
    errores: [],
    emitidoEn: new Date().toISOString(),
    // Se congela el emisor: el domicilio y la condicion frente al IVA se
    // imprimen pero no viajan a ARCA, y una mudanza posterior no debe cambiar
    // un comprobante ya autorizado.
    emisor: emisorDesdeConfig(config),
    request: solicitud,
    response: res.respuesta,
  };
  guardarComprobante(registro);

  informarCae(registro);
  await emitirPdf(config, entorno, registro);
}

// --- Factura E ------------------------------------------------------------

async function emitirE(
  config: ReturnType<typeof leerConfig>,
  entorno: Entorno,
  cliente: ClienteExterior,
  opciones: OpcionesEmitir,
): Promise<void> {
  const ctx: fex.Contexto = { config, entorno };
  const def = TIPOS_CBTE.E;

  const ptoVta = Number(opciones.ptoVta ?? configDe(config, entorno).ptoVtaFex ?? 0);
  if (!ptoVta) {
    throw new Error(
      `No hay punto de venta de facturas E configurado para ${entorno}.\n` +
        'Tiene que ser de tipo "Comprobantes de Exportacion - Web Services" (FEEWS), distinto del de A/B/C.\n' +
        'Configuralo con `arca setup`, o pasalo con --pto-vta. Para ver los habilitados: `arca params ptos-venta-expo`.',
    );
  }

  // Los valores de la factura anterior al mismo cliente mandan sobre los del
  // cliente: si la ultima vez se facturo de otra forma, lo mas probable es que
  // esta vez sea igual que la ultima y no igual que el alta.
  const anterior = ultimaSolicitud(cliente.id, def.codigo, entorno);
  const prev = anterior ? defaultsFex(anterior.registro) : undefined;
  if (anterior) {
    console.log(
      c.dim(`  Se toman los datos de ${describirOrigen(anterior.registro, anterior.deOtroEntorno)}.`),
    );
  }

  const tipoExpo = await select<1 | 2 | 4>({
    message: 'Tipo de exportacion',
    default: prev?.tipoExpo ?? cliente.defaults?.tipoExpo ?? 2,
    choices: TIPOS_EXPO.map((t) => ({ name: `${t.id} — ${t.desc}`, value: t.id as 1 | 2 | 4 })),
  });

  const fecha = opciones.fecha ? normalizarFecha(opciones.fecha) : hoyArca();

  const monedaId = (
    await input({
      message: 'Moneda (codigo ARCA — `arca params monedas-expo`)',
      default: prev?.moneda ?? cliente.defaults?.moneda ?? config.defaults.monedaExterior,
    })
  ).trim().toUpperCase();

  // CanMisMonExt marca que el comprobante se cancela en la misma moneda
  // extranjera, o sea que al emisor le acreditan los dolares y no su conversion
  // a pesos. Solo aplica a la factura E en moneda distinta de PES (1605).
  let canMisMonExt: 'S' | 'N' | undefined;
  if (monedaId !== 'PES') {
    canMisMonExt = await select<'S' | 'N'>({
      message: `Como te van a pagar esta factura?`,
      default: prev?.canMisMonExt ?? 'S',
      choices: [
        { name: `En ${monedaId}, a una cuenta en esa moneda`, value: 'S' },
        { name: 'Convertido a pesos', value: 'N' },
      ],
    });
  }

  // Con CanMisMonExt = "S" la cotizacion deja de ser obligatoria (1602): la
  // operacion no se liquida a pesos. Se ofrece igual porque ARCA la informa y
  // el comprobante la muestra, pero se puede dejar vacia.
  let sugerida = 1;
  if (monedaId !== 'PES') {
    try {
      sugerida = await fex.cotizacion(ctx, monedaId);
    } catch (e) {
      aviso(`No pude obtener la cotizacion de ${monedaId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  let monedaCtz = 1;
  if (monedaId !== 'PES') {
    const opcional = canMisMonExt === 'S';
    const respuesta = await input({
      message:
        `Cotizacion de ${monedaId} a pesos` +
        (sugerida ? c.dim(` (ARCA informa ${textoCtzEditable(sugerida)})`) : '') +
        (opcional ? c.dim(' — vacio para omitirla') : ''),
      // Se precarga el valor de ARCA aunque sea opcional: la representacion
      // impresa tiene un campo Tipo de Cambio y es el que vienen mostrando los
      // comprobantes anteriores. Usar el valor que publica ARCA es ademas lo
      // que satisface 2053, que exige la cotizacion del dia habil anterior.
      // Sin separador de miles: ver textoCtzEditable().
      default: sugerida ? textoCtzEditable(sugerida) : undefined,
      validate: (v) => {
        if (v.trim() === '') {
          return opcional ? true : 'Es obligatoria si el cobro se convierte a pesos (1602)';
        }
        try {
          const n = parsearImporte(v);
          if (!(n > 0)) return 'Tiene que ser mayor a cero';
          // 1604: la cotizacion informada no puede superar en mas de 1 a la
          // oficial. Se verifica aca para no gastar el viaje a ARCA, y porque
          // un separador decimal mal tipeado se delata justo en este margen.
          if (sugerida > 0 && n - sugerida > 1) {
            return `No puede superar en mas de 1 a la oficial, que es ${textoCtzEditable(sugerida)} (1604)`;
          }
          // 1667: tampoco puede pasarse del 400% ni quedar por debajo del 2%.
          if (sugerida > 0 && n < sugerida * 0.02) {
            return `No puede ser inferior al 2% de la oficial, que es ${textoCtzEditable(sugerida)} (1667)`;
          }
          // 1600: hasta 4 enteros y 6 decimales.
          if (n >= 10000) return 'Admite hasta 4 enteros (1600)';
          return true;
        } catch (e) {
          return e instanceof Error ? e.message : 'Invalido';
        }
      },
    });
    monedaCtz = respuesta.trim() === '' ? 0 : parsearImporte(respuesta);
  }

  if (tipoExpo === 2 && monedaId !== 'PES' && monedaCtz > 0) {
    aviso(
      'Para exportacion de servicios ARCA valida (codigo 2053) que la cotizacion sea la del\n' +
        '  dia habil anterior a la emision, divisa vendedor. Verificala antes de confirmar.',
    );
  }

  // Permiso de embarque: solo aplica a exportacion de bienes.
  let permisoExistente: 'S' | 'N' | '' = '';
  const permisos: fex.Permiso[] = [];
  if (tipoExpo === 1) {
    const tiene = await confirm({ message: 'Ya tenes el permiso de embarque (despacho de exportacion)?', default: false });
    permisoExistente = tiene ? 'S' : 'N';
    while (tiene) {
      const idPermiso = (
        await input({
          message: 'Id de permiso (formato 99999AAXX999999A)',
          validate: (v) => (/^[0-9A-Za-z]{16}$/.test(v.trim()) ? true : 'Son 16 caracteres alfanumericos'),
        })
      ).trim().toUpperCase();
      const dstMerc = await number({
        message: 'Pais de destino de la mercaderia (codigo)',
        default: cliente.pais,
        min: 0,
        validate: (v) => (v !== undefined && Number.isInteger(v) ? true : 'Es un codigo entero'),
      });
      permisos.push({ idPermiso, dstMerc: dstMerc ?? cliente.pais });
      if (!(await confirm({ message: 'Agregar otro permiso?', default: false }))) break;
    }
  }

  const incoterms =
    tipoExpo === 1
      ? (
          await input({
            message: 'Incoterms (`arca params incoterms`)',
            default: prev?.incoterms ?? cliente.defaults?.incoterms,
            validate: (v) => (v.trim().length > 0 ? true : 'Obligatorio para exportacion de bienes'),
          })
        ).trim().toUpperCase()
      : (prev?.incoterms ?? cliente.defaults?.incoterms ?? undefined);

  const formaPago = (
    await input({
      message: 'Forma de pago (obligatoria en factura E)',
      // La marca de divisa se compone sobre la forma de pago recordada, para que
      // el historial no termine pisandola ni arrastrandola cuando deja de valer.
      default: formaPagoSugerida(
        prev?.formaPago ?? cliente.defaults?.formaPago ?? 'Transferencia bancaria',
        canMisMonExt === 'S',
      ),
      validate: (v) => (v.trim().length > 0 && v.trim().length <= 50 ? true : 'Entre 1 y 50 caracteres'),
    })
  ).trim();

  const idiomaCbte = await select<1 | 2 | 3>({
    message: 'Idioma del comprobante',
    default: prev?.idiomaCbte ?? cliente.defaults?.idiomaCbte ?? config.defaults.idiomaCbte,
    choices: IDIOMAS.map((i) => ({ name: `${i.id} — ${i.desc}`, value: i.id as 1 | 2 | 3 })),
  });

  // Fecha de pago: obligatoria para servicios y otros (validacion 1672).
  let fechaPago: string | undefined;
  if (tipoExpo === 2 || tipoExpo === 4) {
    const v = await input({
      message: 'Fecha de pago (igual o posterior a la del comprobante)',
      default: fechaLegible(fecha),
    });
    fechaPago = normalizarFecha(v);
  }

  const items = await cargarItems({ conIva: false, conUmed: true, previos: prev?.items });
  const totales = calcularTotalesFex(items);

  const obs =
    (await input({ message: 'Observaciones (opcional, hasta 1000 caracteres)', default: prev?.obs })).trim() ||
    undefined;

  const siguienteNro = (await fex.ultimoComprobante(ctx, ptoVta, def.codigo)).nro + 1;
  const siguienteId = (await fex.ultimoId(ctx)) + 1;

  const solicitud: fex.SolicitudFex = {
    id: siguienteId,
    fecha,
    cbteTipo: def.codigo,
    ptoVta,
    cbteNro: siguienteNro,
    tipoExpo,
    permisoExistente,
    permisos,
    dstCmp: cliente.pais,
    cliente: cliente.nombre,
    cuitPaisCliente: cliente.cuitPaisCliente,
    domicilioCliente: cliente.domicilio,
    idImpositivo: cliente.idImpositivo,
    monedaId,
    monedaCtz,
    canMisMonExt,
    impTotal: totales.impTotal,
    obs,
    formaPago,
    incoterms,
    idiomaCbte,
    items: totales.items,
    fechaPago,
  };

  // Se validan las reglas del manual antes de mostrar el resumen, para no
  // hacer cargar todo de nuevo si falta algo.
  const problemas = fex.validarSolicitudFex(solicitud);
  if (problemas.length > 0) {
    console.log();
    for (const p of problemas) console.log(`  ${c.rojo('✗')} ${p}`);
    throw new Error('Corregí esos puntos y volvé a intentar.');
  }

  titulo('Resumen');
  campo('Emisor', `${config.razonSocial} (CUIT ${config.cuit})`);
  campo('Comprobante', `${def.nombre}  ${String(ptoVta).padStart(5, '0')}-${String(siguienteNro).padStart(8, '0')}`);
  campo('Id requerimiento', siguienteId);
  campo('Fecha', fechaLegible(fecha));
  campo('Cliente', cliente.nombre);
  campo('Pais destino', cliente.pais);
  // Los dos viajan en el comprobante y el impreso lleva una linea para cada
  // uno, asi que el resumen los muestra por separado: es el momento de revisar.
  if (cliente.idImpositivo) campo('Id impositivo', cliente.idImpositivo);
  if (cliente.cuitPaisCliente) campo('CUIT pais', cliente.cuitPaisCliente);
  campo('Tipo exportacion', `${tipoExpo} — ${TIPOS_EXPO.find((t) => t.id === tipoExpo)?.desc ?? ''}`);
  campo(
    'Moneda',
    monedaCtz > 0 ? `${monedaId} @ ${formatearCtz(monedaCtz)}` : `${monedaId} (sin cotizacion)`,
  );
  if (canMisMonExt) {
    campo('Cobro', canMisMonExt === 'S' ? `en ${monedaId}` : 'convertido a pesos');
  }
  if (incoterms) campo('Incoterms', incoterms);
  campo('Forma de pago', formaPago);
  if (fechaPago) campo('Fecha de pago', fechaLegible(fechaPago));
  console.log();
  tabla(
    totales.items.map((it) => ({
      descripcion: it.descripcion.slice(0, 40),
      cant: it.cantidad,
      umed: it.umed,
      'precio u.': importe(it.precioUnitario),
      total: importe(it.totalItem),
    })),
  );
  console.log();
  campo('TOTAL', c.bold(importe(totales.impTotal, monedaId)));
  if (monedaCtz > 0) campo('Equivalente', c.dim(importe(totales.impTotal * monedaCtz, 'ARS')));

  if (entorno === 'produccion') {
    console.log(`\n${c.rojo(c.bold('Esto emite un comprobante FISCAL REAL en produccion.'))}`);
  }
  const ok = opciones.si || (await confirm({ message: 'Solicitar CAE?', default: entorno !== 'produccion' }));
  if (!ok) {
    console.log('Cancelado. No se envio nada a ARCA.');
    return;
  }

  const res = await fex.autorizar(ctx, solicitud);
  guardarUltimoIdLocal(entorno, siguienteId);

  if (res.reproceso === 'S') {
    aviso('ARCA devolvio Reproceso="S": este Id ya tenia un CAE otorgado y se recupero el existente.');
  }

  const registro: ComprobanteRegistro = {
    id: `${entorno}-${def.codigo}-${ptoVta}-${res.cbteNro}`,
    entorno,
    servicio: 'wsfex',
    clienteId: cliente.id,
    clienteNombre: cliente.nombre,
    cbteTipo: def.codigo,
    cbteTipoNombre: def.nombre,
    ptoVta,
    cbteNro: res.cbteNro,
    fecha,
    moneda: monedaId,
    cotizacion: monedaCtz,
    impTotal: totales.impTotal,
    resultado: res.resultado,
    cae: res.cae,
    caeVto: res.caeVto,
    observaciones: res.motivosObs ? [res.motivosObs] : [],
    errores: [],
    emitidoEn: new Date().toISOString(),
    // Se congela el emisor: el domicilio y la condicion frente al IVA se
    // imprimen pero no viajan a ARCA, y una mudanza posterior no debe cambiar
    // un comprobante ya autorizado.
    emisor: emisorDesdeConfig(config),
    request: solicitud,
    response: res.respuesta,
  };
  guardarComprobante(registro);

  informarCae(registro);
  await emitirPdf(config, entorno, registro);
}

/**
 * El PDF se genera despues de guardar el comprobante y nunca puede voltear la
 * emision: el CAE ya esta otorgado y es lo que importa. Si falla, se avisa y se
 * deja la instruccion para reintentar.
 */
async function emitirPdf(
  config: ReturnType<typeof leerConfig>,
  entorno: Entorno,
  registro: ComprobanteRegistro,
): Promise<void> {
  try {
    const ruta = await pdfDeComprobante(config, entorno, registro);
    console.log(`\n  ${c.verde('PDF')}  ${c.bold(ruta)}`);
  } catch (e) {
    aviso(
      `El comprobante se autorizó bien, pero no pude generar el PDF: ` +
        `${e instanceof Error ? e.message : String(e)}\n` +
        `  Reintentá con \`arca pdf ${registro.id}\``,
    );
  }
}

function informarCae(reg: ComprobanteRegistro): void {
  const tipo = tipoCbtePorCodigo(reg.cbteTipo);
  titulo('CAE otorgado');
  exito(
    `${tipo?.nombre ?? `Comprobante ${reg.cbteTipo}`} ` +
      `${String(reg.ptoVta).padStart(5, '0')}-${String(reg.cbteNro).padStart(8, '0')}`,
  );
  campo('CAE', c.bold(reg.cae ?? '(sin CAE)'));
  campo('Vencimiento CAE', reg.caeVto ? fechaLegible(reg.caeVto) : '-');
  campo('Total', importe(reg.impTotal, reg.moneda));
  campo('Resultado', reg.resultado === 'A' ? c.verde('A (aprobado)') : reg.resultado);
  if (reg.observaciones.length > 0) {
    console.log(`\n  ${c.amarillo('Observaciones de ARCA:')}`);
    for (const o of reg.observaciones) console.log(`    - ${o}`);
  }
  console.log(c.dim(`\n  Guardado como ${reg.id}. Ver con \`arca comprobantes show ${reg.id}\`.`));
}
