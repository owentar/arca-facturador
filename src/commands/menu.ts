import { select, input, Separator } from '@inquirer/prompts';
import {
  existeConfig,
  fijarPerfil,
  guardarPerfilActivo,
  leerConfig,
  listarPerfiles,
  perfilActual,
  resolverEntorno,
} from '../config.ts';
import { listarComprobantes, listarClientes } from '../store.ts';
import { TABLAS_PARAM } from '../tables.ts';
import { cmdSetup } from './setup.ts';
import { cmdClienteAgregar, cmdClienteListar, cmdClienteVer, cmdClienteBorrar } from './cliente.ts';
import { cmdEmitir } from './emitir.ts';
import { cmdPdf } from './pdf.ts';
import { cmdPadron } from './padron.ts';
import { cmdEmisor } from './emisor.ts';
import { cmdEstado, cmdParams, cmdCotizacion, cmdComprobantesListar, cmdComprobanteVer } from './consultar.ts';
import { c, titulo, etiquetaEntorno, fechaLegible, importe } from '../ui.ts';
import type { Entorno } from '../types.ts';

// Menu interactivo: lo que se abre al correr `arca` sin argumentos.
//
// Cada opcion termina llamando al mismo comando que existe en la linea de
// comandos, asi que no hay dos caminos que mantener: el menu es solo otra
// forma de llegar.

type Accion = () => Promise<void> | void;

export async function cmdMenu(opciones: { entorno?: string } = {}): Promise<void> {
  if (!existeConfig()) {
    titulo('arca-facturador');
    console.log('  No hay configuracion todavia. Arranquemos por ahi.\n');
    await cmdSetup(opciones);
    return;
  }

  // El entorno se puede cambiar sin salir del menu: en una sesion interactiva
  // no hay forma de pasar --entorno, y emitir en el ambiente equivocado es el
  // error que mas caro sale.
  let entorno: Entorno = resolverEntorno(leerConfig(), opciones.entorno);

  for (;;) {
    const config = leerConfig();
    // Con mas de un emisor configurado, cual esta activo es tan importante como
    // el entorno: los dos deciden donde termina el comprobante.
    const perfiles = listarPerfiles();
    const marcaPerfil = perfiles.length > 1 ? c.dim(` · perfil ${perfilActual()}`) : '';
    console.log(
      `\n${c.bold(config.razonSocial || '(sin razon social)')} ` +
        `${c.dim(`· CUIT ${config.cuit}`)}${marcaPerfil}  ${etiquetaEntorno(entorno)}`,
    );

    const accion = await select<Accion | 'salir' | 'entorno' | 'perfil'>({
      message: 'Que querés hacer?',
      pageSize: 16,
      choices: [
        { name: 'Emitir una factura', value: () => cmdEmitir({ entorno }) },
        { name: 'Ver comprobantes emitidos', value: () => menuComprobantes(entorno) },
        { name: 'Generar el PDF de un comprobante', value: () => menuPdf(entorno) },
        new Separator(),
        { name: 'Clientes', value: () => menuClientes(entorno) },
        { name: 'Consultar un CUIT en el padrón', value: () => menuPadron(entorno) },
        new Separator(),
        { name: 'Estado de la conexión con ARCA', value: () => cmdEstado({ entorno }) },
        { name: 'Tablas de referencia de ARCA', value: () => menuParams(entorno) },
        { name: 'Cotización de una moneda', value: () => menuCotizacion(entorno) },
        new Separator(),
        {
          name: `Cambiar de entorno ${c.dim(`(ahora: ${entorno})`)}`,
          value: 'entorno' as const,
        },
        ...(perfiles.length > 1
          ? [
              {
                name: `Cambiar de emisor ${c.dim(`(ahora: ${perfilActual()})`)}`,
                value: 'perfil' as const,
              },
            ]
          : []),
        { name: 'Mis datos de emisor', value: () => cmdEmisor({ entorno }) },
        { name: 'Configuración', value: () => cmdSetup({ entorno }) },
        new Separator(),
        { name: 'Salir', value: 'salir' as const },
      ],
    });

    if (accion === 'salir') return;

    if (accion === 'perfil') {
      const elegido = await select<string>({
        message: 'Emisor',
        default: perfilActual(),
        choices: perfiles.map((id) => ({ name: id, value: id })),
      });
      fijarPerfil(elegido);
      // Se recuerda, para que la proxima corrida no vuelva al emisor anterior.
      guardarPerfilActivo(elegido);
      // El entorno por defecto es del perfil, no del proceso: cada emisor puede
      // estar configurado solo en homologacion o solo en produccion.
      entorno = resolverEntorno(leerConfig());
      continue;
    }

    if (accion === 'entorno') {
      entorno = await select<Entorno>({
        message: 'Entorno',
        default: entorno,
        choices: [
          { name: 'homologacion — comprobantes de prueba, sin validez fiscal', value: 'homologacion' },
          { name: `produccion — ${c.rojo('comprobantes fiscales reales')}`, value: 'produccion' },
        ],
      });
      continue;
    }

    // Un error de una accion no tiene por que voltear el menu: se muestra y se
    // vuelve a la lista.
    try {
      await accion();
    } catch (e) {
      if (e instanceof Error && e.name === 'ExitPromptError') throw e;
      console.error(`\n${c.rojo('✗')} ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

async function menuClientes(entorno: Entorno): Promise<void> {
  const accion = await select<string>({
    message: 'Clientes',
    choices: [
      { name: 'Listar', value: 'list' },
      { name: 'Agregar', value: 'add' },
      { name: 'Ver uno', value: 'show' },
      { name: 'Borrar', value: 'rm' },
      new Separator(),
      { name: 'Volver', value: 'volver' },
    ],
  });
  if (accion === 'volver') return;
  if (accion === 'list') return cmdClienteListar();
  if (accion === 'add') return cmdClienteAgregar({ entorno });

  const id = await elegirCliente(accion === 'rm' ? 'Cliente a borrar' : 'Cliente');
  if (!id) return;
  if (accion === 'show') return cmdClienteVer(id);
  return cmdClienteBorrar(id);
}

async function elegirCliente(mensaje: string): Promise<string | undefined> {
  const clientes = listarClientes();
  if (clientes.length === 0) {
    console.log(c.dim('  No hay clientes cargados.'));
    return undefined;
  }
  return select<string>({
    message: mensaje,
    choices: clientes.map((cl) => ({ name: `${cl.nombre} ${c.dim(`(${cl.id}, ${cl.tipo})`)}`, value: cl.id })),
  });
}

async function menuComprobantes(entorno: Entorno): Promise<void> {
  cmdComprobantesListar({ entorno });
  const id = await elegirComprobante(entorno, 'Ver el detalle de');
  if (id) cmdComprobanteVer(id, { entorno });
}

async function menuPdf(entorno: Entorno): Promise<void> {
  const id = await elegirComprobante(entorno, 'Generar el PDF de');
  if (id) await cmdPdf(id, { entorno });
}

/** Lista los comprobantes del entorno para elegir uno, con una salida. */
async function elegirComprobante(entorno: Entorno, mensaje: string): Promise<string | undefined> {
  const regs = listarComprobantes(entorno).sort((a, b) => b.emitidoEn.localeCompare(a.emitidoEn));
  if (regs.length === 0) {
    console.log(c.dim(`  No hay comprobantes emitidos en ${entorno}.`));
    return undefined;
  }
  const elegido = await select<string>({
    message: mensaje,
    pageSize: 12,
    choices: [
      ...regs.slice(0, 30).map((r) => ({
        name:
          `${String(r.ptoVta).padStart(5, '0')}-${String(r.cbteNro).padStart(8, '0')} ` +
          `${r.cbteTipoNombre.replace(/ \(.*\)$/, '').padEnd(10)} ` +
          `${fechaLegible(r.fecha)}  ${r.clienteNombre.slice(0, 24).padEnd(24)} ${importe(r.impTotal, r.moneda)}`,
        value: r.id,
      })),
      new Separator(),
      { name: 'Volver', value: '' },
    ],
  });
  return elegido || undefined;
}

async function menuPadron(entorno: Entorno): Promise<void> {
  const cuit = await input({
    message: 'CUIT a consultar',
    validate: (v) => (/^\d{11}$/.test(v.trim().replace(/\D/g, '')) ? true : 'Tienen que ser 11 digitos'),
  });
  await cmdPadron(cuit, { entorno });
}

async function menuParams(entorno: Entorno): Promise<void> {
  const tabla = await select<string>({
    message: 'Tabla',
    pageSize: 14,
    choices: [
      ...Object.entries(TABLAS_PARAM).map(([clave, def]) => ({
        name: `${clave.padEnd(20)} ${c.dim(def.descripcion)}`,
        value: clave,
      })),
      new Separator(),
      { name: 'Volver', value: '' },
    ],
  });
  if (tabla) await cmdParams(tabla, { entorno });
}

async function menuCotizacion(entorno: Entorno): Promise<void> {
  const moneda = await input({
    message: 'Moneda (codigo ARCA, ej. DOL)',
    default: 'DOL',
    validate: (v) => (v.trim().length > 0 ? true : 'No puede estar vacio'),
  });
  const fuente = await select<boolean>({
    message: 'Fuente',
    choices: [
      { name: 'WSFEv1 (facturas A/B/C)', value: false },
      { name: 'WSFEX / base aduanera (factura E)', value: true },
    ],
  });
  await cmdCotizacion(moneda, { entorno, expo: fuente });
}
