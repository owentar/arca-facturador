import { input, select, confirm } from '@inquirer/prompts';
import { configDe, guardarConfig, leerConfig, resolverEntorno } from '../config.ts';
import * as padron from '../padron.ts';
import { textoCondicionIva } from '../padron.ts';
import { c, titulo, campo, exito, aviso, fechaLegible, normalizarFecha, etiquetaEntorno, resumirError } from '../ui.ts';
import type { Config, EmisorImpreso, Entorno } from '../types.ts';

/** Los campos del emisor que se imprimen y que ARCA no recibe por web service. */
export type CamposEmisor = Omit<EmisorImpreso, 'cuit'>;

const CAMPOS: { clave: keyof CamposEmisor; etiqueta: string; fecha?: boolean }[] = [
  { clave: 'razonSocial', etiqueta: 'Razon social' },
  { clave: 'domicilio', etiqueta: 'Domicilio comercial' },
  { clave: 'condicionIva', etiqueta: 'Condicion frente al IVA' },
  { clave: 'ingresosBrutos', etiqueta: 'Ingresos Brutos' },
  { clave: 'inicioActividades', etiqueta: 'Inicio de actividades', fecha: true },
];

/**
 * Consulta el padron y explica el fallo en vez de dejar un error crudo: en
 * homologacion no estar es lo esperable, y en produccion casi siempre es que
 * falta autorizar el servicio.
 */
export async function traerDelPadron(
  config: Config,
  entorno: Entorno,
  cuit: string,
): Promise<padron.DatosPadron | undefined> {
  try {
    const d = await padron.consultar({ config, entorno }, cuit);
    exito(`Padrón: ${c.bold(d.nombre)} — ${d.condicionIva}`);
    if (d.estadoClave && d.estadoClave !== 'ACTIVO') {
      aviso(`El padrón informa la clave fiscal en estado ${d.estadoClave}.`);
    }
    return d;
  } catch (e) {
    const detalle = resumirError(e);
    if (entorno === 'homologacion') {
      // El padron de homologacion no es el padron real: tiene un set fijo de
      // CUITs ficticios que publica ARCA. Un CUIT real nunca va a estar ahi,
      // asi que esto es lo esperable y no un problema de configuracion.
      aviso(
        `El padrón de homologación no tiene datos reales: ARCA lo carga con un set\n` +
          `  fijo de CUITs de prueba, y el tuyo no está entre ellos. Es lo esperable.\n` +
          `  Cargá los datos a mano; en producción sí se completan solos.\n` +
          c.dim(`  Detalle: ${detalle}`),
      );
    } else {
      aviso(
        `No pude consultar el padrón: ${detalle}\n` +
          `  Cargá los datos a mano. Para que funcione, autorizá el servicio ` +
          `${c.bold('ws_sr_constancia_inscripcion')} igual que wsfe y wsfex.`,
      );
    }
    return undefined;
  }
}

/** La fecha de inicio que sugiere el padron: el periodo mas viejo declarado. */
export function inicioDesdeActividades(d: padron.DatosPadron): string | undefined {
  const periodos = d.actividades
    .map((a) => a.periodo)
    .filter((p): p is number => typeof p === 'number' && p > 190000);
  if (periodos.length === 0) return undefined;
  const min = String(Math.min(...periodos));
  // Los periodos vienen como aaaamm; se completa el dia 01.
  return min.length === 6 ? `${min}01` : min.length === 8 ? min : undefined;
}

/**
 * Pide los datos del emisor usando el padron como sugerencia. Lo comparten el
 * setup y `arca emisor`, para que no existan dos versiones de estas preguntas.
 */
export async function pedirDatosEmisor(
  previa: Config,
  datos: padron.DatosPadron | undefined,
): Promise<CamposEmisor> {
  const razonSocial = (
    await input({
      message: 'Razon social / nombre del emisor',
      default: datos?.nombre ?? previa.razonSocial ?? undefined,
      validate: (v) => (v.trim().length > 0 ? true : 'No puede estar vacio'),
    })
  ).trim();

  const domicilio = (
    await input({
      message: 'Domicilio comercial',
      default: datos ? padron.domicilioCompleto(datos) : previa.domicilio || undefined,
    })
  ).trim();

  const condicionIva = await select<string>({
    message: 'Condicion frente al IVA',
    default: datos?.condicionIva ?? previa.condicionIva ?? textoCondicionIva(1),
    // Textuales de ARCA: son las que salen impresas en el comprobante.
    choices: [1, 6, 4, 13].map(textoCondicionIva).map((v) => ({
      name: `${v}${v === datos?.condicionIva ? c.verde('   ← según el padrón') : ''}`,
      value: v,
    })),
  });

  // Ingresos Brutos es provincial: ARCA no lo tiene y hay que cargarlo a mano.
  const ingresosBrutos = (
    await input({
      message: 'Ingresos Brutos (nro. de inscripcion, o "Exento")',
      default: previa.ingresosBrutos || undefined,
    })
  ).trim();

  const inicioSugerido = datos ? inicioDesdeActividades(datos) : undefined;
  if (inicioSugerido && !previa.inicioActividades) {
    console.log(
      c.dim(
        `  (el padrón registra actividad desde ${fechaLegible(inicioSugerido)}; ` +
          `verificá que coincida con tu inicio de actividades)`,
      ),
    );
  }
  const inicioActividades = (
    await input({
      message: 'Fecha de inicio de actividades (dd/mm/aaaa)',
      default: previa.inicioActividades
        ? fechaLegible(previa.inicioActividades)
        : inicioSugerido
          ? fechaLegible(inicioSugerido)
          : undefined,
      validate: (v) => {
        if (v.trim() === '') return true;
        try {
          normalizarFecha(v);
          return true;
        } catch (e) {
          return e instanceof Error ? e.message : 'Fecha invalida';
        }
      },
    })
  ).trim();

  return {
    razonSocial,
    domicilio,
    condicionIva,
    ingresosBrutos,
    inicioActividades: inicioActividades ? normalizarFecha(inicioActividades) : '',
  };
}

/** Los campos que cambiaron, para mostrar antes de guardar. */
export function cambiosEmisor(antes: CamposEmisor, despues: CamposEmisor): (keyof CamposEmisor)[] {
  return CAMPOS.map((f) => f.clave).filter((k) => (antes[k] ?? '') !== (despues[k] ?? ''));
}

/**
 * Refresca los datos del emisor sin rehacer todo el setup. Son los que exige la
 * RG 1415 en la representacion impresa y que ARCA no recibe por web service,
 * asi que cuando cambian (una mudanza) hay que actualizarlos a mano.
 */
export async function cmdEmisor(opciones: { entorno?: string } = {}): Promise<void> {
  const previa = leerConfig();
  const entorno = resolverEntorno(previa, opciones.entorno);

  titulo('Datos del emisor');
  campo('CUIT', previa.cuit || c.dim('(sin configurar)'));
  campo('Entorno', etiquetaEntorno(entorno));
  console.log(c.dim('  Se consulta el padrón de este entorno para sugerir los valores.\n'));

  if (!previa.cuit) {
    aviso('Todavía no hay un CUIT configurado. Corré `arca setup` primero.');
    return;
  }
  if (!configDe(previa, entorno).certPath) {
    aviso(
      `No hay certificado de ${entorno}: el padrón no se puede consultar.\n` +
        `  Podés editar los datos igual, a mano.`,
    );
  }

  const datos = configDe(previa, entorno).certPath
    ? await traerDelPadron(previa, entorno, previa.cuit)
    : undefined;

  const nuevos = await pedirDatosEmisor(previa, datos);
  const cambiados = cambiosEmisor(previa, nuevos);

  if (cambiados.length === 0) {
    exito('No cambió nada: los datos quedan como estaban.');
    return;
  }

  console.log();
  titulo('Cambios');
  for (const clave of cambiados) {
    const def = CAMPOS.find((f) => f.clave === clave)!;
    const ver = (v: string) => (def.fecha && v ? fechaLegible(v) : v || c.dim('(vacío)'));
    campo(def.etiqueta, `${c.rojo(ver(previa[clave]))}  →  ${c.verde(ver(nuevos[clave]))}`);
  }
  console.log(
    c.dim(
      '\n  Los comprobantes ya emitidos guardan su propia copia y no cambian.\n' +
        '  Esto vale para los que emitas de ahora en adelante.',
    ),
  );

  if (!(await confirm({ message: '¿Guardo estos cambios?', default: true }))) {
    aviso('No se guardó nada.');
    return;
  }

  guardarConfig({ ...previa, ...nuevos });
  exito('Datos del emisor actualizados.');
}
