import { Rut } from '../../shared/rut.vo.js';

export type SiiEnvironment = 'CERTIFICATION' | 'PRODUCTION';

export interface SiiSessionToken {
  token: string;
  expiresAt: Date;
}

export interface SiiSendParams {
  env: SiiEnvironment;
  token: string;
  rutSender: Rut;
  rutCompany: Rut;
  envioDteXml: string;
  dteReferenceIds: string[];
}

export interface SiiSendResult {
  trackId: string;
  status: string;
  rawResponse?: string;
}

export interface SiiQueryStatusParams {
  env: SiiEnvironment;
  token: string;
  rutCompany: Rut;
  trackId: string;
}

export type SiiSendStatusEnum = 'EPR' | 'REC' | 'RECH' | 'UNKNOWN';

export interface SiiSendStatusResult {
  status: SiiSendStatusEnum;
  glosa?: string;
  detalle?: string[];
  rawResponse?: string;
}

export interface SiiDteStatusData {
  rutEmpresa: string;
  dvEmpresa: string;
  rutReceptor: string;
  dvReceptor: string;
  tipoDte: string;
  folioDte: string;
  fechaEmisionDte: string;
  montoDte: string;
  firmaDte: string;
}

export interface SiiDteStatusResult {
  RESP_HDR: string | null;
  RESP_BODY: string | null;
  ESTADO: string | null;
  GLOSA: string | null;
  RECIBIDO: string | null;
  TRACKID: string | null;
  rawResponse: string;
}
