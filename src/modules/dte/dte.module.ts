import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { InvoiceSchema } from '../../infrastructure/persistence/mongo/schemas/invoice.schema.js';
import { CancellationSchema } from '../../infrastructure/persistence/mongo/schemas/cancellation.schema.js';
import { MongoCancellationRepository } from '../../infrastructure/persistence/mongo/mongo-cancellation.repository.js';
import {
  CANCELLATION_REPOSITORY_TOKEN, type CancellationRepository
} from '../../domain/dte/ports/cancellation.repository.js';
import { CancelInvoiceUseCase } from '../../application/use-cases/cancel-invoice.use-case.js';
import { CancellationsController } from './cancellations.controller.js';
import { IssuerSchema } from '../../infrastructure/persistence/mongo/schemas/issuer.schema.js';
import { CertificateModule } from '../certificate/certificate.module.js';
import { FolioModule } from '../folio/folio.module.js';
import { SiiModule } from '../sii/sii.module.js';
import {
  CERTIFICATE_REPOSITORY_TOKEN,
  CertificateRepository
} from '../../domain/certificate/ports/certificate.repository.js';
import {
  FOLIO_REPOSITORY_TOKEN,
  FolioRepository
} from '../../domain/folio/ports/folio.repository.js';
import {
  INVOICE_REPOSITORY_TOKEN,
  InvoiceRepository,
  TransmissionRepository
} from '../../domain/dte/ports/invoice.repository.js';
import { ISSUER_REPOSITORY_TOKEN } from '../../domain/dte/ports/issuer.repository.js';
import { MongoInvoiceRepository } from '../../infrastructure/persistence/mongo/mongo-invoice.repository.js';
import { MongoIssuerRepository } from '../../infrastructure/persistence/mongo/mongo-issuer.repository.js';
import { StampInvoiceUseCase } from '../../application/use-cases/stamp-invoice.use-case.js';
import { BuildDteXmlUseCase } from '../../application/use-cases/build-dte-xml.use-case.js';
import { SignDteUseCase } from '../../application/use-cases/sign-dte.use-case.js';
import { CreateEnvioDteUseCase } from '../../application/use-cases/create-envio-dte.use-case.js';
import { SubmitEnvioDteUseCase } from '../../application/use-cases/submit-envio-dte.use-case.js';
import { IssueInvoiceUseCase } from '../../application/use-cases/issue-invoice.use-case.js';
import { GenerateDtePdfUseCase } from '../../application/use-cases/generate-dte-pdf.use-case.js';
import { InvoicesController } from './invoices.controller.js';
import { TenantsController } from './tenants.controller.js';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: 'Invoice', schema: InvoiceSchema },
      { name: 'InvoiceCancellation', schema: CancellationSchema },
      { name: 'Issuer', schema: IssuerSchema }
    ]),
    CertificateModule,
    FolioModule,
    forwardRef(() => SiiModule)
  ],
  controllers: [InvoicesController, TenantsController, CancellationsController],
  providers: [
    {
      provide: CANCELLATION_REPOSITORY_TOKEN,
      useClass: MongoCancellationRepository
    },
    {
      provide: CancelInvoiceUseCase,
      useFactory: (invoices: InvoiceRepository, cancellations: CancellationRepository, issuer: IssueInvoiceUseCase) =>
        new CancelInvoiceUseCase(invoices, cancellations, issuer),
      inject: [INVOICE_REPOSITORY_TOKEN, CANCELLATION_REPOSITORY_TOKEN, IssueInvoiceUseCase]
    },
    {
      provide: INVOICE_REPOSITORY_TOKEN,
      useClass: MongoInvoiceRepository
    },
    {
      provide: ISSUER_REPOSITORY_TOKEN,
      useClass: MongoIssuerRepository
    },
    {
      provide: StampInvoiceUseCase,
      useClass: StampInvoiceUseCase
    },
    {
      provide: BuildDteXmlUseCase,
      useClass: BuildDteXmlUseCase
    },
    {
      provide: SignDteUseCase,
      useFactory: (certRepo: CertificateRepository) =>
        new SignDteUseCase(certRepo),
      inject: [CERTIFICATE_REPOSITORY_TOKEN]
    },
    {
      provide: CreateEnvioDteUseCase,
      useFactory: (certRepo: CertificateRepository) =>
        new CreateEnvioDteUseCase(certRepo),
      inject: [CERTIFICATE_REPOSITORY_TOKEN]
    },
    {
      provide: IssueInvoiceUseCase,
      useFactory: (
        folioRepo: FolioRepository,
        certRepo: CertificateRepository,
        invRepo: TransmissionRepository,
        stampInvoiceUseCase: StampInvoiceUseCase,
        buildDteXmlUseCase: BuildDteXmlUseCase,
        signDteUseCase: SignDteUseCase,
        createEnvioDteUseCase: CreateEnvioDteUseCase,
        submitEnvioDteUseCase: SubmitEnvioDteUseCase
      ) =>
        new IssueInvoiceUseCase(
          folioRepo,
          certRepo,
          invRepo,
          stampInvoiceUseCase,
          buildDteXmlUseCase,
          signDteUseCase,
          createEnvioDteUseCase,
          submitEnvioDteUseCase
        ),
      inject: [
        FOLIO_REPOSITORY_TOKEN,
        CERTIFICATE_REPOSITORY_TOKEN,
        INVOICE_REPOSITORY_TOKEN,
        StampInvoiceUseCase,
        BuildDteXmlUseCase,
        SignDteUseCase,
        CreateEnvioDteUseCase,
        SubmitEnvioDteUseCase
      ]
    },
    {
      provide: GenerateDtePdfUseCase,
      useFactory: (invRepo: InvoiceRepository) =>
        new GenerateDtePdfUseCase(invRepo),
      inject: [INVOICE_REPOSITORY_TOKEN]
    }
  ],
  exports: [
    INVOICE_REPOSITORY_TOKEN,
    ISSUER_REPOSITORY_TOKEN,
    StampInvoiceUseCase,
    BuildDteXmlUseCase,
    SignDteUseCase,
    CreateEnvioDteUseCase,
    IssueInvoiceUseCase,
    GenerateDtePdfUseCase,
    MongooseModule
  ]
})
export class DteModule {}
