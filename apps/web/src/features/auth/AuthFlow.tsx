import { PRODUCT_NAME } from '../../brand';
import { LayoutGrid } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Alert, Button, Form } from '@heroui/react';
import type { ZodType } from 'zod';
import {
  emailRequestSchema,
  emailSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
  type AccountDto,
} from '@gather/contracts';
import { AppLink } from '../../routing/AppLink';
import { authPaths, parseRoute, safeReturnTo, type AuthView } from '../../routing/routes';
import { ApiClient, ApiError } from '../../lib/api';
import { AuthShell } from './AuthShell';
import { AuthField, AuthSubmit, type AuthFieldName, type AuthFieldProps } from './AuthFields';
import { messageForApi } from './messages';
import './auth-components.css';

const email: AuthFieldProps = {
  name: 'email',
  label: 'Email',
  type: 'email',
  autoComplete: 'email',
  maxLength: 254,
};
const password: AuthFieldProps = {
  name: 'password',
  label: 'Password',
  type: 'password',
  autoComplete: 'current-password',
  maxLength: 128,
};
const newPassword: AuthFieldProps = {
  ...password,
  autoComplete: 'new-password',
  hint: 'Use at least 15 characters.',
};
const verificationCode: AuthFieldProps = {
  name: 'token',
  label: 'Verification code',
  autoComplete: 'one-time-code',
  inputMode: 'numeric',
  maxLength: 43,
  hint: 'Enter the six-digit code or use the original link in your email.',
};
const pages = {
  login: {
    title: 'Welcome back',
    description: 'Sign in to open your team’s shared workspace.',
    fields: [email, password],
    schema: loginSchema,
    action: 'Sign in',
    pending: 'Signing in…',
    links: [
      ['register', 'Create an account'],
      ['forgot', 'Forgot password?'],
      ['resend', 'Resend verification code'],
    ],
  },
  register: {
    title: 'Create your account',
    description: 'Create your account, then verify your email.',
    step: 'Account setup · Step 1 of 2',
    fields: [
      { name: 'displayName', label: 'Name', autoComplete: 'name', maxLength: 80 },
      email,
      newPassword,
    ],
    schema: registerSchema,
    action: 'Create account',
    pending: 'Creating account…',
    links: [['login', 'Already have an account? Sign in']],
  },
  verify: {
    title: 'Verify your email',
    description: 'Enter your code in the browser you used to register.',
    step: 'Account setup · Step 2 of 2',
    fields: [verificationCode],
    schema: verifyEmailSchema,
    action: 'Verify email',
    pending: 'Verifying…',
    links: [
      ['resend', 'Request a new verification code'],
      ['forgot', 'Recover an existing account'],
      ['login', 'Back to sign in'],
    ],
  },
  resend: {
    title: 'Resend verification',
    description:
      'Use the browser where you registered. Wait at least one minute between code requests.',
    fields: [email],
    schema: emailRequestSchema,
    action: 'Resend code',
    pending: 'Requesting code…',
    links: [
      ['verify', 'Enter a verification code'],
      ['login', 'Back to sign in'],
    ],
  },
  forgot: {
    title: 'Reset your password',
    description: 'If there’s an account for this email, we’ll send a reset code.',
    step: 'Password recovery · Step 1 of 2',
    fields: [email],
    schema: emailRequestSchema,
    action: 'Send reset code',
    pending: 'Requesting code…',
    links: [
      ['login', 'Back to sign in'],
      ['register', 'Create an account'],
    ],
  },
  reset: {
    title: 'Choose a new password',
    description: 'Enter the reset code from your email and choose a new password.',
    step: 'Password recovery · Step 2 of 2',
    fields: [
      email,
      { ...verificationCode, label: 'Reset code' },
      { ...newPassword, name: 'newPassword', label: 'New password' },
    ],
    schema: resetPasswordSchema,
    action: 'Reset password',
    pending: 'Updating password…',
    links: [
      ['forgot', 'Request another reset code'],
      ['login', 'Back to sign in'],
    ],
  },
} satisfies Record<
  AuthView,
  {
    title: string;
    description: string;
    step?: string;
    fields: AuthFieldProps[];
    schema: ZodType<{ email: string }>;
    action: string;
    pending: string;
    links: [AuthView, string][];
  }
>;

type FieldErrors = Partial<Record<AuthFieldName, string>>;

function fieldMessage(name: AuthFieldName, view: AuthView) {
  switch (name) {
    case 'email':
      return 'Enter a valid email address.';
    case 'displayName':
      return 'Enter a name between 2 and 80 characters.';
    case 'token':
      return 'Enter the six-digit code or use the original link in your email.';
    case 'password':
      if (view === 'login') return 'Enter your password.';
      return 'Use a password between 15 and 128 characters.';
    case 'newPassword':
      return 'Use a password between 15 and 128 characters.';
  }
}

export default function AuthFlow({
  api,
  onLogin,
  onPasswordReset,
  initialNotice,
  initialRetry,
  onRetry,
  onCancelInvitation,
}: {
  api: ApiClient;
  onLogin: (account: AccountDto) => Promise<void>;
  onPasswordReset: (notice: string) => void;
  initialNotice: string;
  initialRetry: boolean;
  onRetry: () => void;
  onCancelInvitation?: (() => void) | undefined;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const route = parseRoute(location.pathname);
  const view = route.kind === 'auth' ? route.view : 'login';
  const page = pages[view];
  const query = new URLSearchParams(location.search);
  const verificationEmail = emailSchema.safeParse(query.get('email'));
  const missingRegistration = view === 'verify' && !verificationEmail.success;
  const [address, setAddress] = useState(query.get('email') ?? '');
  const routeNotice = (location.state as { notice?: string } | null)?.notice ?? '';
  const [notice, setNotice] = useState(routeNotice || initialNotice);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [focusRequest, setFocusRequest] = useState<{ target: AuthFieldName | 'feedback' }>();
  const activeRequest = useRef<AbortController | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    titleRef.current?.focus();
    return () => activeRequest.current?.abort();
  }, []);
  useLayoutEffect(() => {
    if (!focusRequest) return;
    if (focusRequest.target === 'feedback') feedbackRef.current?.focus();
    else document.getElementById(`auth-input-${focusRequest.target}`)?.focus();
  }, [focusRequest]);

  function pathFor(next: AuthView, nextEmail = address) {
    const params = new URLSearchParams();
    if (query.has('returnTo')) params.set('returnTo', safeReturnTo(query.get('returnTo')));
    if (nextEmail) params.set('email', nextEmail);
    return authPaths[next] + (params.size ? `?${params}` : '');
  }

  function move(next: AuthView, nextEmail: string, message: string, replace = false) {
    navigate(pathFor(next, nextEmail), { state: { notice: message }, replace });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (activeRequest.current || missingRegistration) return;
    const input = Object.fromEntries(new FormData(event.currentTarget));
    if (view === 'verify' && verificationEmail.success) input['email'] = verificationEmail.data;
    const parsed = page.schema.safeParse(input);
    setError('');
    setNotice('');
    if (!parsed.success) {
      const errors: FieldErrors = {};
      for (const field of page.fields) {
        if (parsed.error.issues.some((issue) => issue.path[0] === field.name)) {
          errors[field.name] = fieldMessage(field.name, view);
        }
      }
      const invalid = page.fields.find(({ name }) => errors[name]);
      setFieldErrors(errors);
      if (!invalid) setError('Check the entered details and try again.');
      setFocusRequest({ target: invalid?.name ?? 'feedback' });
      return;
    }

    setFieldErrors({});
    const request = new AbortController();
    activeRequest.current = request;
    setBusy(true);
    const { signal } = request;
    const values = parsed.data;
    try {
      switch (view) {
        case 'login': {
          const account = await api.login(values, signal);
          if (!signal.aborted) await onLogin(account);
          break;
        }
        case 'register':
          await api.register(values, signal);
          if (!signal.aborted)
            move(
              'verify',
              values.email,
              'If the address can be registered, instructions will be sent.',
            );
          break;
        case 'verify': {
          const account = await api.verify(values, signal);
          if (!signal.aborted) await onLogin(account);
          break;
        }
        case 'resend':
          await api.resendVerification(values, signal);
          if (!signal.aborted)
            move(
              'verify',
              values.email,
              'If the address can be verified, a new code will be sent.',
            );
          break;
        case 'forgot':
          await api.forgotPassword(values, signal);
          if (!signal.aborted)
            move(
              'reset',
              values.email,
              'If the address has an account, reset instructions will be sent.',
            );
          break;
        case 'reset': {
          await api.resetPassword(values, signal);
          if (signal.aborted) break;
          const message = 'Your password has been reset. Sign in with the new password.';
          onPasswordReset(message);
          move('login', values.email, message, true);
          break;
        }
      }
    } catch (caught) {
      if (signal.aborted) return;
      if (
        caught instanceof ApiError &&
        caught.code === 'invalid_token' &&
        (view === 'verify' || view === 'reset')
      ) {
        setFieldErrors({ token: messageForApi(caught) });
        setFocusRequest({ target: 'token' });
      } else {
        setError(messageForApi(caught));
        setFocusRequest({ target: 'feedback' });
      }
    } finally {
      if (!signal.aborted) {
        activeRequest.current = null;
        setBusy(false);
      }
    }
  }

  const links: [AuthView, string][] = missingRegistration
    ? [
        ['register', 'Create an account'],
        ['forgot', 'Recover an existing account'],
        ['login', 'Back to sign in'],
      ]
    : page.links;

  return (
    <AuthShell>
      <div className="auth-stage">
        <section className="auth-layout" aria-label="Gather Lite account access">
          <aside className="auth-story" aria-label="A shared office for your team">
            <div className="auth-story-topline">
              <span className="auth-story-spark" aria-hidden="true" />A calmer way to work together
            </div>
            <div className="auth-story-copy">
              <h2>
                Make room for
                <br />
                <em>good work.</em>
              </h2>
              <p>Bring your people into one shared office, wherever the day takes them.</p>
            </div>
            <div className="auth-room-illustration" aria-hidden="true">
              <div className="auth-room-orbit auth-room-orbit-one" />
              <div className="auth-room-orbit auth-room-orbit-two" />
              <div className="auth-room-grid" />
              <span className="auth-room-avatar auth-room-avatar-one">AM</span>
              <span className="auth-room-avatar auth-room-avatar-two">JL</span>
              <span className="auth-room-avatar auth-room-avatar-three">SK</span>
              <div className="auth-room-note">
                <span className="auth-room-note-icon">
                  <LayoutGrid size={16} />
                </span>
                <span>
                  <strong>Your team, together</strong>
                  <small>One shared place to connect</small>
                </span>
                <span className="auth-room-note-dot" />
              </div>
            </div>
            <div className="auth-story-footer">
              <span>{PRODUCT_NAME.toUpperCase()}</span>
              <span>Work feels better together.</span>
            </div>
          </aside>

          <section
            id="main-content"
            className="auth-flow-card auth-form-panel"
            data-auth-view={view}
            tabIndex={-1}
            aria-labelledby="auth-title"
          >
            <div className="auth-form-panel-inner">
              {'step' in page && <p className="auth-step">{page.step}</p>}
              <h1 id="auth-title" ref={titleRef} tabIndex={-1}>
                {page.title}
              </h1>
              <p className="auth-subtitle">{page.description}</p>
              {error && (
                <div id="auth-feedback" ref={feedbackRef} tabIndex={-1}>
                  <Alert status="danger" role="alert">
                    <Alert.Content>
                      <Alert.Description>{error}</Alert.Description>
                    </Alert.Content>
                  </Alert>
                </div>
              )}
              {!error && notice && (
                <Alert
                  id="auth-feedback"
                  status={view === 'login' && routeNotice ? 'success' : 'accent'}
                  role="status"
                >
                  <Alert.Content>
                    <Alert.Description>{notice}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
              {missingRegistration ? (
                <p className="auth-recovery-guidance">
                  Open the verification link from your email in the browser where you registered, or
                  start registration again.
                </p>
              ) : (
                <Form
                  className="auth-form"
                  aria-labelledby="auth-title"
                  aria-describedby={error || notice ? 'auth-feedback' : undefined}
                  aria-busy={busy}
                  validationBehavior="aria"
                  onSubmit={(event) => void submit(event)}
                >
                  {page.fields.map((field) => (
                    <AuthField
                      key={field.name}
                      {...field}
                      error={fieldErrors[field.name]}
                      defaultValue={
                        field.name === 'email'
                          ? address
                          : field.name === 'token'
                            ? (query.get('token') ?? query.get('code') ?? '')
                            : undefined
                      }
                      onChange={(value) => {
                        if (field.name === 'email') setAddress(value);
                        if (fieldErrors[field.name])
                          setFieldErrors((previous) => ({ ...previous, [field.name]: undefined }));
                      }}
                    />
                  ))}
                  <AuthSubmit busy={busy} label={page.action} pendingLabel={page.pending} />
                </Form>
              )}
              <nav className="auth-related-links" aria-label="Related account steps">
                {links.map(([next, label]) => (
                  <AppLink key={next} className="link" to={pathFor(next)}>
                    {label}
                  </AppLink>
                ))}
              </nav>
              {onCancelInvitation && (
                <Button
                  className="auth-retry"
                  variant="secondary"
                  isDisabled={busy}
                  onPress={onCancelInvitation}
                >
                  Cancel invitation
                </Button>
              )}
              {initialRetry && view === 'login' && (
                <Button
                  className="auth-retry"
                  variant="secondary"
                  isDisabled={busy}
                  onPress={onRetry}
                >
                  Retry connection
                </Button>
              )}
            </div>
          </section>
        </section>
      </div>
    </AuthShell>
  );
}
