export function createLoginSubmissionGate() {
  let submitting = false;
  return {
    enter(): boolean {
      if (submitting) return false;
      submitting = true;
      return true;
    },
    leave(): void {
      submitting = false;
    },
  };
}
