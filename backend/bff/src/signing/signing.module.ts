import { Module } from '@nestjs/common';
import { AcceptSignerAdapter } from './accept.adapter';
import { AutographSignerAdapter } from './autograph.adapter';
import { BiometricSignerAdapter } from './biometric.adapter';
import { DigitalSignerAdapter } from './digital.adapter';
import { MultilateralSignerAdapter } from './multilateral.adapter';
import { MultilateralClient } from './multilateral/multilateral.client';
import { MultilateralLedger } from './multilateral/multilateral.ledger';
import { PasskeySignerAdapter } from './passkey.adapter';
import { SigningRouter } from './signing.router';
import { PdfStampService } from './pdf-stamp.service';
import { SignaturePolicyService } from './signature-policy';
import { KEY_CUSTODIAN } from './pki/key-custodian';
import { Pkcs11KeyCustodian } from './pki/pkcs11-key-custodian';
import { SoftwareKeyCustodian } from './pki/software-key-custodian';
import { IssuedCertificatesService } from './pki/issued-certificates.service';
import { PkiController } from './pki/pki.controller';
import { WebauthnModule } from '../webauthn/webauthn.module';
import { CeremonyModule } from '../ceremony/ceremony.module';
import { SshSignerAdapter } from './ssh.adapter';
import { OneTimeCertSignerAdapter } from './one-time-cert.adapter';
import { VideoSignerAdapter } from './video.adapter';

const keyCustodianProvider = {
  provide: KEY_CUSTODIAN,
  useClass:
    (process.env.KEY_CUSTODIAN ?? 'software').toLowerCase() === 'pkcs11'
      ? Pkcs11KeyCustodian
      : SoftwareKeyCustodian,
};

@Module({
  imports: [WebauthnModule, CeremonyModule],
  controllers: [PkiController],
  providers: [
    IssuedCertificatesService,
    keyCustodianProvider,
    SoftwareKeyCustodian,
    Pkcs11KeyCustodian,
    DigitalSignerAdapter,
    AutographSignerAdapter,
    BiometricSignerAdapter,
    AcceptSignerAdapter,
    PasskeySignerAdapter,
    MultilateralClient,
    MultilateralLedger,
    MultilateralSignerAdapter,
    SshSignerAdapter,
    OneTimeCertSignerAdapter,
    VideoSignerAdapter,
    SigningRouter,
    PdfStampService,
    SignaturePolicyService,
  ],
  exports: [SigningRouter, PdfStampService, BiometricSignerAdapter, SignaturePolicyService, KEY_CUSTODIAN],
})
export class SigningModule {}
