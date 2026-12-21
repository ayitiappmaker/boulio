export type RegistrationDiagnosticCode =
  | 'REG-01' // session retrieval
  | 'REG-02' // session identity mismatch
  | 'REG-03' // draft read
  | 'REG-04' // draft write
  | 'REG-05' // secure request ID
  | 'REG-06' // signup request
  | 'REG-07'; // signup outcome persistence

export class RegistrationDiagnosticError extends Error {
  constructor(readonly code: RegistrationDiagnosticCode) {
    super(code);
    this.name = 'RegistrationDiagnosticError';
  }
}

// Deliberately discard the provider error: it can contain customer or session data.
export async function registrationStage<T>(code: RegistrationDiagnosticCode, action: () => T | Promise<T>): Promise<T> {
  try {
    return await action();
  } catch {
    throw new RegistrationDiagnosticError(code);
  }
}

export function secureRegistrationRequestId(create: () => string): string {
  try {
    return create();
  } catch {
    throw new RegistrationDiagnosticError('REG-05');
  }
}
