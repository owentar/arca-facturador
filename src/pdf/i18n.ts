// Etiquetas de la representacion impresa de la factura E, por idioma.
//
// La factura E se emite en el idioma que indica Cmp.Idioma_cbte (1 español,
// 2 ingles, 3 portugues) y ARCA traduce el formulario entero. Las cadenas en
// ingles estan tomadas literalmente de un comprobante emitido por
// "Comprobantes en Linea", para que el documento sea reconocible por quien ya
// vio uno oficial (bancos, contadores, la contraparte del exterior).

export type Idioma = 1 | 2 | 3;

export type Etiquetas = {
  /**
   * Los tres ejemplares tal como los nombra ARCA. En español la tercera es
   * COPIA y no TRIPLICADO, que es el termino de la RG 1415 pero no el que
   * imprime "Comprobantes en Linea".
   */
  ejemplar: readonly [string, string, string];
  titulo: string;
  companyName: string;
  address: string;
  vatCondition: string;
  invoiceNo: string;
  invoiceDate: string;
  cuit: string;
  grossIncome: string;
  startDate: string;
  leyendaExenta: string;
  customer: string;
  cuitPais: string;
  taxCode: string;
  currency: string;
  receiptDestination: string;
  termsOfPayment: string;
  paymentDate: string;
  incoterms: string;
  item: string;
  description: string;
  quantity: string;
  unitPrice: string;
  amountPerItem: string;
  unit: string;
  exchangeRate: string;
  totalAmount: string;
  cae: string;
  caeVto: string;
  autorizado: string;
  descargo: string;
  observaciones: string;
};

const ES: Etiquetas = {
  ejemplar: ['ORIGINAL', 'DUPLICADO', 'COPIA'],
  titulo: 'FACTURA DE EXPORTACIÓN',
  companyName: 'Razón Social:',
  address: 'Domicilio Comercial:',
  vatCondition: 'Condición frente al IVA:',
  invoiceNo: 'Compr. Nro:',
  invoiceDate: 'Fecha de Emisión:',
  cuit: 'CUIT:',
  grossIncome: 'Ingresos Brutos:',
  startDate: 'Fecha de Inicio de Actividades:',
  leyendaExenta: 'IVA EXENTO OPERACIÓN DE EXPORTACIÓN',
  customer: 'Señor(es):',
  cuitPais: 'CUIT País:',
  taxCode: 'ID Impositivo:',
  currency: 'Divisa:',
  receiptDestination: 'Destino del Comprobante:',
  termsOfPayment: 'Forma de Pago:',
  paymentDate: 'Fecha de Pago:',
  incoterms: 'Incoterms:',
  item: 'Ítem',
  description: 'Descripción',
  quantity: 'Cantidad',
  unitPrice: 'Precio Unit.',
  amountPerItem: 'Total por ítem',
  unit: 'U. Medida:',
  exchangeRate: 'Tipo de Cambio:',
  totalAmount: 'Importe Total:',
  cae: 'CAE N°:',
  caeVto: 'Fecha de Vto. de CAE:',
  autorizado: 'Comprobante Autorizado',
  descargo: 'Esta Agencia no se responsabiliza por la veracidad de los datos ingresados en el detalle de la operación',
  observaciones: 'Observaciones:',
};

// Tomadas literalmente de un comprobante de "Comprobantes en Linea".
const EN: Etiquetas = {
  ejemplar: ['ORIGINAL', 'DUPLICATE', 'COPY'],
  titulo: 'EXPORT INVOICE',
  companyName: 'Company Name:',
  address: 'Address:',
  vatCondition: 'VAT Condition:',
  invoiceNo: 'Invoice No.:',
  invoiceDate: 'Invoice Date:',
  cuit: 'CUIT:',
  grossIncome: 'Gross Income:',
  startDate: 'Start Date of Activities:',
  leyendaExenta: 'IVA EXENTO OPERACIÓN DE EXPORTACIÓN',
  customer: 'Customer:',
  cuitPais: 'CUIT País:',
  taxCode: 'Tax Code/ID:',
  currency: 'Currency:',
  receiptDestination: 'Receipt destination:',
  termsOfPayment: 'Terms of Payment:',
  paymentDate: 'Payment Date:',
  incoterms: 'Incoterms:',
  item: 'Item',
  description: 'Description',
  quantity: 'Quantity',
  unitPrice: 'Unit Price',
  amountPerItem: 'Amount per item',
  unit: 'Unit:',
  exchangeRate: 'Exchange Rate:',
  totalAmount: 'Total Amount:',
  cae: 'CAE N°:',
  caeVto: 'Fecha de Vto. de CAE:',
  autorizado: 'Comprobante Autorizado',
  descargo: 'The Agency is not responsible for the accuracy of the data entered into the details of the operation',
  observaciones: 'Remarks:',
};

// Sin un comprobante oficial en portugues a mano, estas quedan como traduccion
// propia: el resto del formato es identico.
const PT: Etiquetas = {
  ...EN,
  ejemplar: ['ORIGINAL', 'DUPLICATA', 'CÓPIA'],
  titulo: 'FATURA DE EXPORTAÇÃO',
  companyName: 'Razão Social:',
  address: 'Endereço:',
  vatCondition: 'Condição perante o IVA:',
  invoiceNo: 'Comprovante N°:',
  invoiceDate: 'Data de Emissão:',
  grossIncome: 'Receita Bruta:',
  startDate: 'Início de Atividades:',
  customer: 'Cliente:',
  taxCode: 'Identificação Fiscal:',
  currency: 'Moeda:',
  receiptDestination: 'Destino do comprovante:',
  termsOfPayment: 'Forma de Pagamento:',
  paymentDate: 'Data de Pagamento:',
  item: 'Item',
  description: 'Descrição',
  quantity: 'Quantidade',
  unitPrice: 'Preço Unitário',
  amountPerItem: 'Valor do item',
  unit: 'Unidade:',
  exchangeRate: 'Taxa de Câmbio:',
  totalAmount: 'Valor Total:',
  observaciones: 'Observações:',
};

/** Separador decimal: ARCA usa coma en los comprobantes en español. */
export function separadorDecimal(idioma: Idioma): 'es-AR' | 'en-US' {
  return idioma === 2 ? 'en-US' : 'es-AR';
}

export function etiquetas(idioma: Idioma): Etiquetas {
  return idioma === 2 ? EN : idioma === 3 ? PT : ES;
}
