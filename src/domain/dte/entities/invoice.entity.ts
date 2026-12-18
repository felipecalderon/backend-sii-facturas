import { Issuer } from './issuer.entity.js';
import { Receiver } from './receiver.entity.js';
import { InvoiceItem } from './invoice-item.entity.js';
import { InvoiceTotals } from '../values/invoice-totals.vo.js';
import { TipoDte } from '../values/dte-type.vo.js';
import { FiscalValidationError } from '../errors/fiscal-domain.error.js';
import type { SiiEnvironment } from '../../sii/values/sii-domain.types.js';

export enum InvoiceStatus {
  DRAFT = 'DRAFT',
  FOLIO_ASSIGNED = 'FOLIO_ASSIGNED',
  BUILT = 'BUILT',
  STAMPED = 'STAMPED',
  SIGNED = 'SIGNED',
  PERSISTED = 'PERSISTED',
  SUBMITTED = 'SUBMITTED',
  ACCEPTED = 'ACCEPTED',
  REJECTED = 'REJECTED',
  OBSERVED = 'OBSERVED',
  UNKNOWN = 'UNKNOWN'
}

export interface CreateInvoiceDraftProps {
  environment?: SiiEnvironment;
  tenantId: string;
  tipoDte?: TipoDte;
  fechaEmision: Date;
  emisor: Issuer;
  receptor: Receiver;
  items: InvoiceItem[];
  tasaIva?: number;
  idempotencyKey?: string;
}

export interface CancellationReference {
  readonly tpoDocRef: 33 | 34 | 61;
  readonly folioRef: number;
  readonly fchRef: string;
  readonly codRef: 1;
  readonly razonRef: string;
}

export interface InvoiceProps {
  environment?: SiiEnvironment;
  referencia?: CancellationReference;
  tenantId: string;
  tipoDte: TipoDte;
  folio?: number;
  fechaEmision: Date;
  emisor: Issuer;
  receptor: Receiver;
  items: InvoiceItem[];
  totales: InvoiceTotals;
  estado: InvoiceStatus;
  idempotencyKey?: string;
  tedXml?: string;
  dteXml?: string;
  signedDteXml?: string;
  envioDteXml?: string;
  transmissionStage?: string;
  updatedAt?: Date;
  trackId?: string;
  glosaRechazo?: string;
  observaciones?: string[];
}

export class Invoice {
  public readonly environment?: SiiEnvironment;
  public readonly transmissionStage?: string;
  public readonly updatedAt?: Date;
  public readonly referencia?: CancellationReference;
  public readonly tenantId: string;
  public readonly tipoDte: TipoDte;
  private _folio?: number;
  public readonly fechaEmision: Date;
  public readonly emisor: Issuer;
  public readonly receptor: Receiver;
  public readonly items: readonly InvoiceItem[];
  public readonly totales: InvoiceTotals;
  private _estado: InvoiceStatus;
  private _tedXml?: string;
  private _dteXml?: string;
  private _signedDteXml?: string;
  private _envioDteXml?: string;
  private _trackId?: string;
  private _glosaRechazo?: string;
  private _observaciones?: string[];
  public readonly idempotencyKey?: string;

  private constructor(props: InvoiceProps) {
    this.transmissionStage = props.transmissionStage;
    this.updatedAt = props.updatedAt;
    this.environment = props.environment;
    this.referencia = props.referencia && Object.freeze({ ...props.referencia });
    this.tenantId = props.tenantId;
    this.tipoDte = props.tipoDte;
    this._folio = props.folio;
    this.fechaEmision = props.fechaEmision;
    this.emisor = props.emisor;
    this.receptor = props.receptor;
    this.items = Object.freeze([...props.items]);
    this.totales = props.totales;
    this._estado = props.estado;
    this._tedXml = props.tedXml;
    this._dteXml = props.dteXml;
    this._signedDteXml = props.signedDteXml;
    this._envioDteXml = props.envioDteXml;
    this._trackId = props.trackId;
    this._glosaRechazo = props.glosaRechazo;
    this._observaciones = props.observaciones
      ? (Object.freeze([...props.observaciones]) as string[])
      : undefined;
    this.idempotencyKey = props.idempotencyKey;
  }

  public static createDraft(props: CreateInvoiceDraftProps): Invoice {
    if (!props.tenantId || props.tenantId.trim().length === 0) {
      throw new FiscalValidationError(
        'El tenantId es obligatorio para toda operación'
      );
    }
    if (!props.emisor) {
      throw new FiscalValidationError('Los datos del emisor son obligatorios');
    }
    if (!props.receptor) {
      throw new FiscalValidationError(
        'Los datos del receptor son obligatorios'
      );
    }
    if (!props.items || props.items.length === 0) {
      throw new FiscalValidationError(
        'Una factura debe contener al menos un ítem'
      );
    }

    // Validar líneas correlativas
    const lineNumbers = props.items.map((i) => i.linea);
    const uniqueLines = new Set(lineNumbers);
    if (uniqueLines.size !== lineNumbers.length) {
      throw new FiscalValidationError(
        'Existen números de línea duplicados en el detalle de la factura'
      );
    }

    const tipoDte = props.tipoDte ?? TipoDte.facturaElectronica();
    const calculatedTotals = InvoiceTotals.forInvoice(tipoDte, props.items, props.tasaIva);

    return new Invoice({
      tenantId: props.tenantId,
      environment: props.environment,
      tipoDte,
      fechaEmision: props.fechaEmision,
      emisor: props.emisor,
      receptor: props.receptor,
      items: props.items,
      totales: calculatedTotals,
      estado: InvoiceStatus.DRAFT,
      idempotencyKey: props.idempotencyKey
    });
  }

  public static createCancellation(
    original: Invoice,
    environment: SiiEnvironment,
    idempotencyKey: string,
    fchRef: string,
    razonRef: string
  ): Invoice {
    const tipo = original.tipoDte.code;
    if ((tipo !== 33 && tipo !== 34 && tipo !== 61) || !original.folio ||
        original.estado !== InvoiceStatus.ACCEPTED) {
      throw new FiscalValidationError('Solo se pueden anular documentos 33, 34 o 61 aceptados por el SII');
    }
    if (original.environment && original.environment !== environment) {
      throw new FiscalValidationError('La factura pertenece a otro ambiente');
    }
    if (!idempotencyKey.trim() || !razonRef.trim() || razonRef.length > 90 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(fchRef)) {
      throw new FiscalValidationError('Clave de idempotencia o referencia de anulación inválida');
    }
    if (tipo === 34 || (tipo === 61 && original.items.every(item => item.esExento))) {
      original.totales.validateExempt(original.items);
    }
    return new Invoice({
      tenantId: original.tenantId,
      environment,
      tipoDte: TipoDte.of(tipo === 61 ? 56 : 61),
      fechaEmision: new Date(),
      emisor: original.emisor,
      receptor: original.receptor,
      items: [...original.items],
      totales: original.totales,
      estado: InvoiceStatus.DRAFT,
      idempotencyKey,
      referencia: {
        tpoDocRef: tipo,
        folioRef: original.folio,
        fchRef,
        codRef: 1,
        razonRef: razonRef.trim()
      }
    });
  }

  public static reconstitute(props: InvoiceProps): Invoice {
    return new Invoice(props);
  }

  public assignFolio(folio: number): void {
    if (this._estado !== InvoiceStatus.DRAFT) {
      throw new FiscalValidationError(
        `No se puede asignar folio a una factura en estado ${this._estado}. Debe estar en DRAFT.`
      );
    }
    if (!Number.isInteger(folio) || folio <= 0) {
      throw new FiscalValidationError(
        `Folio fiscal inválido: ${folio}. Debe ser un entero positivo.`
      );
    }

    this._folio = folio;
    this._estado = InvoiceStatus.FOLIO_ASSIGNED;
  }

  public stampTed(tedXml: string): void {
    if (this._estado !== InvoiceStatus.FOLIO_ASSIGNED) {
      throw new FiscalValidationError(
        `No se puede timbrar una factura en estado ${this._estado}. Debe estar en FOLIO_ASSIGNED.`
      );
    }
    if (!this._folio || this._folio <= 0) {
      throw new FiscalValidationError(
        'No se puede timbrar una factura sin un folio asignado válido.'
      );
    }
    if (!tedXml || !tedXml.includes('<TED')) {
      throw new FiscalValidationError('El XML de timbre TED es inválido.');
    }

    this._tedXml = tedXml;
    this._estado = InvoiceStatus.STAMPED;
  }

  public setDteXml(dteXml: string): void {
    if (this._estado !== InvoiceStatus.STAMPED) {
      throw new FiscalValidationError(
        `No se puede asociar XML DTE a una factura en estado ${this._estado}. Debe estar en STAMPED.`
      );
    }
    if (!this._tedXml) {
      throw new FiscalValidationError(
        'No se puede generar DTE sin un timbre TED asociado.'
      );
    }
    if (!dteXml || !dteXml.includes('<DTE')) {
      throw new FiscalValidationError('El contenido XML del DTE es inválido.');
    }

    this._dteXml = dteXml;
    this._estado = InvoiceStatus.BUILT;
  }

  public sign(signedDteXml: string): void {
    if (this._estado !== InvoiceStatus.BUILT) {
      throw new FiscalValidationError(
        `No se puede firmar una factura en estado ${this._estado}. Debe estar en BUILT.`
      );
    }
    if (!signedDteXml || !signedDteXml.includes('<Signature')) {
      throw new FiscalValidationError(
        'El XML firmado debe incluir la firma digital <Signature>.'
      );
    }

    this._signedDteXml = signedDteXml;
    this._estado = InvoiceStatus.SIGNED;
  }

  public attachEnvioDte(envioDteXml: string): void {
    if (!envioDteXml || !envioDteXml.includes('<EnvioDTE')) {
      throw new FiscalValidationError(
        'El XML del sobre EnvioDTE es inválido: debe contener el nodo raíz <EnvioDTE>.'
      );
    }

    this._envioDteXml = envioDteXml;
  }

  public markPersisted(): void {
    if (this._estado !== InvoiceStatus.SIGNED) {
      throw new FiscalValidationError(
        `No se puede marcar como PERSISTED una factura en estado ${this._estado}. Debe estar en SIGNED.`
      );
    }
    this._estado = InvoiceStatus.PERSISTED;
  }

  public markSubmitted(trackId: string): void {
    if (
      this._estado !== InvoiceStatus.PERSISTED &&
      this._estado !== InvoiceStatus.SIGNED &&
      this._estado !== InvoiceStatus.UNKNOWN
    ) {
      throw new FiscalValidationError(
        `No se puede marcar como SUBMITTED una factura en estado ${this._estado}. Debe estar en PERSISTED, SIGNED o UNKNOWN.`
      );
    }
    if (!trackId || trackId.trim().length === 0) {
      throw new FiscalValidationError(
        'El trackId emitido por el SII es obligatorio para transicionar a SUBMITTED.'
      );
    }

    this._trackId = trackId.trim();
    this._estado = InvoiceStatus.SUBMITTED;
  }

  public markAccepted(): void {
    if (this._estado === InvoiceStatus.ACCEPTED) {
      return;
    }
    if (
      this._estado !== InvoiceStatus.SUBMITTED &&
      this._estado !== InvoiceStatus.UNKNOWN
    ) {
      throw new FiscalValidationError(
        `No se puede marcar como ACCEPTED una factura en estado ${this._estado}. Debe estar en SUBMITTED o UNKNOWN.`
      );
    }
    this._estado = InvoiceStatus.ACCEPTED;
  }

  public markRejected(motivo: string): void {
    if (this._estado === InvoiceStatus.REJECTED) {
      this._glosaRechazo = motivo;
      return;
    }
    if (
      this._estado !== InvoiceStatus.SUBMITTED &&
      this._estado !== InvoiceStatus.UNKNOWN
    ) {
      throw new FiscalValidationError(
        `No se puede marcar como REJECTED una factura en estado ${this._estado}. Debe estar en SUBMITTED o UNKNOWN.`
      );
    }
    this._glosaRechazo = motivo;
    this._estado = InvoiceStatus.REJECTED;
  }

  public markObserved(observaciones: string[]): void {
    if (this._estado === InvoiceStatus.OBSERVED) {
      this._observaciones = Object.freeze([...observaciones]) as string[];
      return;
    }
    if (
      this._estado !== InvoiceStatus.SUBMITTED &&
      this._estado !== InvoiceStatus.UNKNOWN
    ) {
      throw new FiscalValidationError(
        `No se puede marcar como OBSERVED una factura en estado ${this._estado}. Debe estar en SUBMITTED o UNKNOWN.`
      );
    }
    this._observaciones = Object.freeze([...observaciones]) as string[];
    this._estado = InvoiceStatus.OBSERVED;
  }

  public markUnknown(razon?: string): void {
    if (razon) {
      this._glosaRechazo = razon;
    }
    this._estado = InvoiceStatus.UNKNOWN;
  }

  public get folio(): number | undefined {
    return this._folio;
  }

  public get estado(): InvoiceStatus {
    return this._estado;
  }

  public get tedXml(): string | undefined {
    return this._tedXml;
  }

  public get dteXml(): string | undefined {
    return this._dteXml;
  }

  public get signedDteXml(): string | undefined {
    return this._signedDteXml;
  }

  public get envioDteXml(): string | undefined {
    return this._envioDteXml;
  }

  public get trackId(): string | undefined {
    return this._trackId;
  }

  public get glosaRechazo(): string | undefined {
    return this._glosaRechazo;
  }

  public get observaciones(): readonly string[] | undefined {
    return this._observaciones;
  }
}
