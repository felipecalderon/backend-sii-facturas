import { Money } from '../../shared/money.vo.js';
import {
  FiscalCalculationMismatchError,
  FiscalValidationError
} from '../errors/fiscal-domain.error.js';
import { InvoiceItem } from '../entities/invoice-item.entity.js';
import type { TipoDte } from './dte-type.vo.js';

export interface InvoiceTotalsProps {
  montoNeto: Money;
  montoExento: Money;
  tasaIva: number;
  montoIva: Money;
  montoTotal: Money;
}

export class InvoiceTotals {
  public readonly montoNeto: Money;
  public readonly montoExento: Money;
  public readonly tasaIva: number;
  public readonly montoIva: Money;
  public readonly montoTotal: Money;

  private constructor(props: InvoiceTotalsProps) {
    this.montoNeto = props.montoNeto;
    this.montoExento = props.montoExento;
    this.tasaIva = props.tasaIva;
    this.montoIva = props.montoIva;
    this.montoTotal = props.montoTotal;
  }

  public static create(props: InvoiceTotalsProps): InvoiceTotals {
    if (props.tasaIva < 0) {
      throw new FiscalValidationError('La tasa de IVA no puede ser negativa');
    }

    const expectedIvaClp =
      props.montoNeto.isZero() || props.tasaIva === 0
        ? 0
        : props.montoNeto
            .multiply((props.tasaIva / 100).toString())
            .toClpInteger();

    if (props.montoIva.toClpInteger() !== expectedIvaClp) {
      throw new FiscalCalculationMismatchError(
        'montoIva',
        expectedIvaClp,
        props.montoIva.toClpInteger()
      );
    }

    const expectedTotalClp =
      props.montoNeto.toClpInteger() +
      props.montoExento.toClpInteger() +
      props.montoIva.toClpInteger();

    if (props.montoTotal.toClpInteger() !== expectedTotalClp) {
      throw new FiscalCalculationMismatchError(
        'montoTotal',
        expectedTotalClp,
        props.montoTotal.toClpInteger()
      );
    }

    return new InvoiceTotals(props);
  }

  public static forInvoice(
    tipoDte: TipoDte,
    items: InvoiceItem[],
    tasaIva?: number
  ): InvoiceTotals {
    if (!items.length) {
      throw new FiscalValidationError('Una factura debe contener al menos un ítem');
    }
    if (!tipoDte.isFacturaElectronica() && !tipoDte.isFacturaExenta()) {
      throw new FiscalValidationError('La emisión de facturas admite únicamente DTE 33 y 34');
    }
    const exenta = tipoDte.isFacturaExenta();
    if (exenta && items.some((item) => item.esExento !== true)) {
      throw new FiscalValidationError('El DTE 34 requiere esExento=true en todas las líneas');
    }
    if (exenta && tasaIva !== undefined && tasaIva !== 0) {
      throw new FiscalValidationError('El DTE 34 requiere omitir tasaIva o indicar 0');
    }
    if (!exenta && items.every((item) => item.esExento)) {
      throw new FiscalValidationError('Una factura con todas sus líneas exentas debe ser DTE 34');
    }
    const totals = InvoiceTotals.calculateFromItems(
      items,
      exenta ? 0 : tasaIva ?? 19,
      items[0].precioUnitario.currency
    );
    if (exenta) totals.validateExempt(items);
    return totals;
  }

  public validateExempt(items: readonly InvoiceItem[]): void {
    const sum = items.reduce((total, item) => total + item.getMontoItemClp(), 0);
    if (
      !items.length ||
      items.some((item) => !item.esExento || item.precioUnitario.isZero()) ||
      this.tasaIva !== 0 ||
      !this.montoNeto.isZero() ||
      !this.montoIva.isZero() ||
      !Number.isSafeInteger(sum) ||
      sum < 0 ||
      this.getExentoClp() !== sum ||
      this.getTotalClp() !== sum
    ) {
      throw new FiscalValidationError(
        'El DTE 34 exige precios positivos, MntExe y MntTotal iguales a la suma de las líneas exentas, sin neto ni IVA'
      );
    }
  }

  public static calculateFromItems(
    items: InvoiceItem[],
    tasaIva: number = 19,
    currency: string = 'CLP'
  ): InvoiceTotals {
    if (items.length === 0) {
      throw new FiscalValidationError(
        'No se pueden calcular totales sin ítems'
      );
    }

    let netoSum = Money.zero(currency);
    let exentoSum = Money.zero(currency);

    for (const item of items) {
      // Sumar los importes de línea redondeados a pesos, como en MontoItem.
      const itemClp = Money.fromInteger(item.getMontoItemClp(), currency);
      if (item.esExento) {
        exentoSum = exentoSum.add(itemClp);
      } else {
        netoSum = netoSum.add(itemClp);
      }
    }

    const ivaCalculated =
      netoSum.isZero() || tasaIva === 0
        ? Money.zero(currency)
        : Money.fromInteger(
            netoSum.multiply((tasaIva / 100).toString()).toClpInteger(),
            currency
          );

    const totalCalculated = netoSum.add(exentoSum).add(ivaCalculated);

    return new InvoiceTotals({
      montoNeto: netoSum,
      montoExento: exentoSum,
      tasaIva,
      montoIva: ivaCalculated,
      montoTotal: totalCalculated
    });
  }

  public getNetoClp(): number {
    return this.montoNeto.toClpInteger();
  }

  public getExentoClp(): number {
    return this.montoExento.toClpInteger();
  }

  public getIvaClp(): number {
    return this.montoIva.toClpInteger();
  }

  public getTotalClp(): number {
    return this.montoTotal.toClpInteger();
  }
}
