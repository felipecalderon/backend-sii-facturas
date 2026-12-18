import { Type } from 'class-transformer';
import { IsIn, IsString, Length, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { SiiEnvironment } from '../../../domain/sii/values/sii-domain.types.js';

export class CancellationQueryDto {
  @ApiProperty({ enum: [33, 34, 61], description: 'Documento a anular. El 61 genera un 56 en certificación.' })
  @Type(() => Number)
  @IsIn([33, 34, 61])
  tipoDte!: number;

  @ApiProperty({ enum: ['CERTIFICATION', 'PRODUCTION'] })
  @IsIn(['CERTIFICATION', 'PRODUCTION'])
  environment!: SiiEnvironment;
}

export class CancelInvoiceDto {
  @ApiPropertyOptional({ description: 'Obligatoria para 33 y 34. Para 61 enviar {} y se usará la razón fija.', maxLength: 90 })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Length(1, 90)
  razonRef?: string;
}

class RelatedDocumentDto {
  @ApiProperty({ enum: [33, 34, 61, 56] })
  tipoDte!: number;

  @ApiPropertyOptional()
  folio?: number;

  @ApiPropertyOptional({ description: 'Estado fiscal histórico del documento' })
  estado?: string;

  @ApiPropertyOptional({ description: 'Identificador del envío al SII, con ceros iniciales' })
  trackId?: string;
}

export class CancellationStatusDto {
  @ApiProperty()
  tenantId!: string;

  @ApiProperty({ enum: ['CERTIFICATION', 'PRODUCTION'] })
  environment!: string;

  @ApiProperty({ type: RelatedDocumentDto })
  original!: RelatedDocumentDto;

  @ApiProperty({ type: RelatedDocumentDto })
  factura!: RelatedDocumentDto;

  @ApiProperty({ type: RelatedDocumentDto })
  notaCredito!: RelatedDocumentDto;

  @ApiPropertyOptional({ type: RelatedDocumentDto })
  notaDebito?: RelatedDocumentDto;

  @ApiProperty({ enum: ['PENDING', 'CANCELLED', 'REJECTED', 'REVERSED'] })
  estadoAnulacion!: string;

  @ApiProperty({ enum: ['ACTIVE', 'CANCELLED'], description: 'Efecto comercial derivado de las notas aceptadas' })
  estadoComercialFactura!: string;

  @ApiProperty()
  requiereRevision!: boolean;

  @ApiPropertyOptional({ description: 'Solo para POST. Una repetición no dispara otro envío.' })
  isDuplicate?: boolean;
}
