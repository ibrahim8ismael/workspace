import { Button, Description, FieldError, Input, Label, Spinner, TextField } from '@heroui/react';

export type AuthFieldName = 'email' | 'displayName' | 'password' | 'token' | 'newPassword';

export type AuthFieldProps = {
  name: AuthFieldName;
  label: string;
  autoComplete: 'email' | 'name' | 'current-password' | 'new-password' | 'one-time-code';
  type?: 'text' | 'email' | 'password';
  inputMode?: 'numeric';
  maxLength?: number;
  hint?: string;
};

export function AuthField({
  name,
  label,
  type = 'text',
  autoComplete,
  inputMode,
  maxLength,
  hint,
  error,
  defaultValue,
  onChange,
}: AuthFieldProps & {
  error?: string | undefined;
  defaultValue?: string | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <TextField
      name={name}
      type={type}
      onChange={onChange}
      defaultValue={defaultValue}
      isRequired
      isInvalid={Boolean(error)}
    >
      <Label>{label}</Label>
      <Input
        id={`auth-input-${name}`}
        autoComplete={autoComplete}
        inputMode={inputMode}
        maxLength={maxLength}
        spellCheck={type === 'email' || name === 'token' ? false : undefined}
      />
      {hint && <Description>{hint}</Description>}
      {error && <FieldError>{error}</FieldError>}
    </TextField>
  );
}

export function AuthSubmit({
  busy,
  label,
  pendingLabel,
}: {
  busy: boolean;
  label: string;
  pendingLabel: string;
}) {
  return (
    <Button className="auth-submit" type="submit" variant="primary" fullWidth isPending={busy}>
      {busy && <Spinner size="sm" aria-hidden="true" />}
      {busy ? pendingLabel : label}
    </Button>
  );
}
