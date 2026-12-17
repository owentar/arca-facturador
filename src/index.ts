#!/usr/bin/env node
import { Command } from 'commander';
import { cmdSetup } from './commands/setup.ts';
import {
  cmdClienteAgregar,
  cmdClienteListar,
  cmdClienteVer,
  cmdClienteBorrar,
} from './commands/cliente.ts';
import { cmdEmitir } from './commands/emitir.ts';
import { cmdPdf } from './commands/pdf.ts';
import { cmdPadron } from './commands/padron.ts';
import { cmdEmisor } from './commands/emisor.ts';
import { cmdMenu } from './commands/menu.ts';
import { cmdPerfilListar, cmdPerfilUsar, cmdPerfilAgregar } from './commands/perfil.ts';
import {
  cmdEstado,
  cmdParams,
  cmdCotizacion,
  cmdComprobantesListar,
  cmdComprobanteVer,
  cmdConsultarEnArca,
} from './commands/consultar.ts';
import { ArcaRechazo } from './wsfev1.ts';
import { FexRechazo } from './wsfex.ts';
import { SoapError } from './soap.ts';
import { fijarPerfil, resolverPerfil } from './config.ts';
import { c, error } from './ui.ts';

const programa = new Command();

programa
  .name('arca')
  .description(
    'Emision de facturas A, B, C y E en ARCA (ex AFIP).\n' +
      'A/B/C van por WSFEv1 y E por WSFEX: son dos web services distintos,\n' +
      'con puntos de venta y tickets de acceso separados.',
  )
  .version('1.0.0')
  .option('-e, --entorno <nombre>', 'homologacion | produccion (por defecto, el de la configuracion)')
  .option('-P, --perfil <id>', 'Emisor con el que facturar (por defecto, el ultimo elegido)');

// El perfil decide de que directorio sale la configuracion, asi que tiene que
// quedar fijado antes de que cualquier comando lea algo de disco.
programa.hook('preAction', (cmd) => {
  fijarPerfil(resolverPerfil(cmd.opts().perfil));
});

programa
  .command('menu', { isDefault: true })
  .description('Menu interactivo (es lo que se abre al correr `arca` sin argumentos)')
  .action(() => cmdMenu({ entorno: programa.opts().entorno }));

programa
  .command('setup')
  .description('Configura el emisor, el certificado y los puntos de venta de un entorno')
  .action(() => cmdSetup({ entorno: programa.opts().entorno }));

programa
  .command('emisor')
  .description('Refresca tus datos (razon social, domicilio, condicion IVA) desde el padron')
  .action(() => cmdEmisor({ entorno: programa.opts().entorno }));

programa
  .command('estado')
  .description('Verifica conectividad, ticket de acceso, puntos de venta y ultima numeracion')
  .option('--forzar-ticket', 'Pide un ticket nuevo al WSAA ignorando el cacheado')
  .action((opts) => cmdEstado({ ...programa.opts(), forzarTicket: opts.forzarTicket }));

// --- Perfiles -------------------------------------------------------------

const perfil = programa
  .command('perfil')
  .description('Emisores configurados: cada uno con su CUIT, certificado y numeracion');

perfil
  .command('list', { isDefault: true })
  .alias('ls')
  .description('Lista los perfiles configurados')
  .action(() => cmdPerfilListar());

perfil
  .command('use <id>')
  .alias('usar')
  .description('Deja ese perfil como el activo para las proximas corridas')
  .action((id) => cmdPerfilUsar(id));

perfil
  .command('add <id>')
  .alias('nuevo')
  .description('Crea un perfil y corre el setup para ese emisor')
  .action((id) => cmdPerfilAgregar(id, { entorno: programa.opts().entorno }));

// --- Clientes -------------------------------------------------------------

const cliente = programa.command('cliente').description('Alta y consulta de clientes');

cliente
  .command('add')
  .alias('nuevo')
  .description('Agrega un cliente')
  .action(() => cmdClienteAgregar({ entorno: programa.opts().entorno }));

cliente
  .command('list')
  .alias('ls')
  .description('Lista los clientes')
  .option('-t, --tipo <tipo>', 'Filtra por "nacional" o "exterior"')
  .action((opts) => cmdClienteListar(opts));

cliente
  .command('show <id>')
  .alias('ver')
  .description('Muestra un cliente')
  .action((id) => cmdClienteVer(id));

cliente
  .command('rm <id>')
  .alias('borrar')
  .description('Borra un cliente')
  .option('-y, --si', 'No pedir confirmacion')
  .action((id, opts) => cmdClienteBorrar(id, opts));

// --- Emision --------------------------------------------------------------

programa
  .command('emitir')
  .alias('facturar')
  .description('Emite una factura y obtiene el CAE')
  .option('-c, --cliente <id>', 'Id o nombre del cliente')
  .option('-t, --tipo <tipo>', 'A, B, C o E')
  .option('-p, --pto-vta <numero>', 'Punto de venta (por defecto, el de la configuracion)')
  .option('-f, --fecha <fecha>', 'Fecha del comprobante (dd/mm/aaaa). Por defecto, hoy')
  .option('-y, --si', 'No pedir confirmacion final')
  .action((opts) => cmdEmitir({ ...opts, entorno: programa.opts().entorno }));

// --- Comprobantes ---------------------------------------------------------

const comprobantes = programa
  .command('comprobantes')
  .alias('cbtes')
  .description('Historial de comprobantes emitidos');

comprobantes
  .command('list', { isDefault: true })
  .alias('ls')
  .description('Lista los comprobantes emitidos')
  .option('-c, --cliente <id>', 'Filtra por cliente')
  .option('-n, --limite <n>', 'Cantidad maxima a mostrar', '30')
  .action((opts) => cmdComprobantesListar({ ...opts, entorno: programa.opts().entorno }));

comprobantes
  .command('show <id>')
  .alias('ver')
  .description('Muestra un comprobante del historial local')
  .option('--json', 'Imprime el registro completo, con request y respuesta de ARCA')
  .action((id, opts) => cmdComprobanteVer(id, { ...opts, entorno: programa.opts().entorno }));

programa
  .command('pdf [id]')
  .description('Genera el PDF de un comprobante ya emitido (sin id, el ultimo)')
  .option('-s, --salida <dir>', 'Carpeta destino (por defecto, la configurada)')
  .option('--solo-original', 'Una sola pagina en vez de los tres ejemplares')
  .action((id, opts) => cmdPdf(id, { ...opts, entorno: programa.opts().entorno }));

programa
  .command('consultar')
  .description('Consulta a ARCA un comprobante ya autorizado')
  .requiredOption('-t, --tipo <tipo>', 'A, B, C o E')
  .requiredOption('-p, --pto-vta <numero>', 'Punto de venta')
  .requiredOption('-n, --nro <numero>', 'Numero de comprobante')
  .action((opts) => cmdConsultarEnArca({ ...opts, entorno: programa.opts().entorno }));

// --- Tablas de referencia -------------------------------------------------

programa
  .command('padron <cuit>')
  .description('Consulta la constancia de inscripcion de un CUIT en el padron de ARCA')
  .action((cuit) => cmdPadron(cuit, { entorno: programa.opts().entorno }));

programa
  .command('params [tabla]')
  .description('Imprime una tabla de parametros de ARCA (sin argumento, lista las disponibles)')
  .action((tabla) => cmdParams(tabla, { entorno: programa.opts().entorno }));

programa
  .command('cotizacion <moneda>')
  .description('Cotizacion de una moneda segun ARCA')
  .option('-f, --fecha <aaaammdd>', 'Fecha de la cotizacion')
  .option('--expo', 'Consulta la base aduanera (WSFEX) en vez de WSFEv1')
  .action((moneda, opts) => cmdCotizacion(moneda, { ...opts, entorno: programa.opts().entorno }));

// --- Manejo de errores ----------------------------------------------------

/**
 * Los errores esperables (ARCA rechaza, falta configuracion, el usuario corta
 * con Ctrl-C) salen como un mensaje legible. El stack solo aparece con DEBUG=1,
 * porque para un error de validacion de ARCA no aporta nada.
 */
function manejarError(e: unknown): never {
  if (e instanceof Error && e.name === 'ExitPromptError') {
    console.log('\nCancelado.');
    process.exit(130);
  }

  if (e instanceof ArcaRechazo || e instanceof FexRechazo) {
    error(e.message);
    console.error(
      c.dim('\n  Los codigos estan explicados en el manual del desarrollador:\n' +
        '  WSFEv1: https://www.arca.gob.ar/ws/documentacion/manuales/manual-desarrollador-ARCA-COMPG.pdf\n' +
        '  WSFEX:  https://arca.gob.ar/ws/documentacion/manuales/WSFEX-Manualparaeldesarrollador_V3.1.1_ARCA.pdf'),
    );
  } else if (e instanceof SoapError) {
    error(e.message);
    if (process.env.DEBUG) console.error(e.cuerpo);
  } else if (e instanceof Error) {
    error(e.message);
    if (process.env.DEBUG) console.error(e.stack);
  } else {
    error(String(e));
  }
  process.exit(1);
}

process.on('unhandledRejection', manejarError);

try {
  await programa.parseAsync(process.argv);
} catch (e) {
  manejarError(e);
}
