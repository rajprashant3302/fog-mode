/**
 * Account sign-up and JWT sign-in, plus direct entry into Guest mode.
 *
 * Sign-up stores passenger contact details (name, email, password hash, Telegram username,
 * +91 mobile number, preferred language) in the Users table. Logging in returns a signed JWT so
 * the trip form only needs train info and the phone-alert opt-in checkbox.
 */
import type { ContactLanguage, SignupRequest } from "@fogmode/contracts";
import { ArrowRight, KeyRound, TriangleAlert, UserCheck, UserPlus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ApiRequestError, api } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { LOOKS } from "@/lib/daypart";
import { useDaypart } from "@/lib/daypart-context";

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INDIAN_PHONE = /^\+91[0-9]{10}$/;
const TELEGRAM_USERNAME = /^@?[A-Za-z0-9_]{5,32}$/;

type Errors = Record<string, string>;

export function AuthPage({ initialTab = "login" }: { initialTab?: "login" | "signup" }) {
  const navigate = useNavigate();
  const { part } = useDaypart();
  const { user, signInWithAuth, logout } = useAuth();
  const [tab, setTab] = useState<"login" | "signup">(initialTab);

  // Login form state
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginSubmitting, setLoginSubmitting] = useState(false);

  // Signup form state
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [telegramUsername, setTelegramUsername] = useState("");
  const [phone, setPhone] = useState("");
  const [language, setLanguage] = useState<ContactLanguage>("en");
  const [signupErrors, setSignupErrors] = useState<Errors>({});
  const [signupFormError, setSignupFormError] = useState<string | null>(null);
  const [signupSubmitting, setSignupSubmitting] = useState(false);

  const clearSignupError = (field: string) =>
    setSignupErrors(({ [field]: _dropped, ...rest }) => rest);

  const submitLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLoginError(null);
    if (!EMAIL_SHAPE.test(loginEmail.trim())) {
      setLoginError("Enter a valid email address.");
      return;
    }
    if (!loginPassword) {
      setLoginError("Enter your password.");
      return;
    }
    setLoginSubmitting(true);
    try {
      const auth = await api.login({
        email: loginEmail.trim().toLowerCase(),
        password: loginPassword,
      });
      signInWithAuth(auth);
      navigate("/start");
    } catch (caught) {
      setLoginError(
        caught instanceof ApiRequestError ? caught.message : "Could not sign in. Try again.",
      );
    } finally {
      setLoginSubmitting(false);
    }
  };

  const validateSignup = (payload: SignupRequest): Errors => {
    const found: Errors = {};
    if (!payload.name.trim()) found.name = "Enter your full name";
    if (!EMAIL_SHAPE.test(payload.email)) found.email = "Check the email address";
    if (payload.password.length < 8) found.password = "Use a password of at least 8 characters";
    if (payload.telegramUsername && !TELEGRAM_USERNAME.test(payload.telegramUsername)) {
      found.telegramUsername = "Telegram username must be 5 to 32 letters, numbers, or _";
    }
    if (payload.phone && !INDIAN_PHONE.test(payload.phone)) {
      found.phone = "Enter +91 followed by 10 digits, such as +919876543210";
    }
    return found;
  };

  const submitSignup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSignupFormError(null);
    const payload: SignupRequest = {
      name: name.trim(),
      email: email.trim().toLowerCase(),
      password,
      telegramUsername: telegramUsername.trim() || null,
      phone: phone.trim() || null,
      language,
    };
    const found = validateSignup(payload);
    if (Object.keys(found).length > 0) {
      setSignupErrors(found);
      return;
    }
    setSignupSubmitting(true);
    try {
      const auth = await api.signup(payload);
      signInWithAuth(auth);
      navigate("/start");
    } catch (caught) {
      if (!(caught instanceof ApiRequestError)) {
        setSignupFormError("Something went wrong creating your account. Try again.");
      } else if (caught.field) {
        setSignupErrors({ [caught.field]: caught.message });
      } else {
        setSignupFormError(caught.message);
      }
    } finally {
      setSignupSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:py-12">
      <header className="mb-8 max-w-2xl space-y-3">
        <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
          Passenger account
        </p>
        <h1 className="font-display text-4xl leading-none font-bold tracking-wide uppercase sm:text-5xl">
          Travel {LOOKS[part].when} with one tap
        </h1>
        <p className="text-base text-muted-foreground sm:text-lg">
          Save your alert phone, email, Telegram handle, and language once—or jump straight into
          Guest mode without signing in.
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <Card className="p-5 sm:p-6">
          {user && (
            <Alert className="mb-5">
              <UserCheck aria-hidden="true" />
              <AlertTitle>Signed in as {user.name}</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>Your alert preferences are ready for your next journey.</span>
                <div className="flex gap-2">
                  <Button asChild size="sm">
                    <Link to="/start">Add train journey</Link>
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={logout}>
                    Sign out
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          )}

          <Tabs value={tab} onValueChange={(v) => setTab(v as "login" | "signup")}>
            <TabsList className="mb-4 grid w-full grid-cols-2">
              <TabsTrigger value="login">
                <KeyRound aria-hidden="true" className="size-4" /> Log in
              </TabsTrigger>
              <TabsTrigger value="signup">
                <UserPlus aria-hidden="true" className="size-4" /> Create account
              </TabsTrigger>
            </TabsList>

            <TabsContent value="login">
              <form noValidate onSubmit={submitLogin} className="space-y-4">
                {loginError && (
                  <Alert variant="destructive">
                    <TriangleAlert aria-hidden="true" />
                    <AlertTitle>Could not sign in</AlertTitle>
                    <AlertDescription>{loginError}</AlertDescription>
                  </Alert>
                )}
                <div className="grid gap-1.5">
                  <Label htmlFor="login-email">Email</Label>
                  <Input
                    id="login-email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    className="h-11 md:h-10"
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="login-password">Password</Label>
                  <Input
                    id="login-password"
                    type="password"
                    autoComplete="current-password"
                    placeholder="Your password"
                    className="h-11 md:h-10"
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                  />
                </div>
                <Button
                  type="submit"
                  size="lg"
                  disabled={loginSubmitting}
                  className="h-11 w-full sm:w-auto sm:px-8"
                >
                  {loginSubmitting ? "Signing in…" : "Log in with JWT"}
                </Button>
              </form>
            </TabsContent>

            <TabsContent value="signup">
              <form noValidate onSubmit={submitSignup} className="space-y-4">
                {signupFormError && (
                  <Alert variant="destructive">
                    <TriangleAlert aria-hidden="true" />
                    <AlertTitle>Could not create account</AlertTitle>
                    <AlertDescription>{signupFormError}</AlertDescription>
                  </Alert>
                )}
                <div className="grid gap-4 sm:grid-cols-2">
                  <AuthField
                    id="signup-name"
                    label="Full name"
                    autoComplete="name"
                    placeholder="Prashant Raj"
                    value={name}
                    error={signupErrors.name}
                    onChange={(v) => {
                      setName(v);
                      clearSignupError("name");
                    }}
                  />
                  <AuthField
                    id="signup-email"
                    label="Email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    value={email}
                    error={signupErrors.email}
                    onChange={(v) => {
                      setEmail(v);
                      clearSignupError("email");
                    }}
                  />
                  <AuthField
                    id="signup-password"
                    label="Password"
                    type="password"
                    autoComplete="new-password"
                    placeholder="At least 8 characters"
                    value={password}
                    error={signupErrors.password}
                    onChange={(v) => {
                      setPassword(v);
                      clearSignupError("password");
                    }}
                  />
                  <AuthField
                    id="signup-telegram"
                    label="Telegram username (optional)"
                    placeholder="@prashant_rail"
                    hint="Your Telegram @handle for your profile."
                    value={telegramUsername}
                    error={signupErrors.telegramUsername}
                    onChange={(v) => {
                      setTelegramUsername(v);
                      clearSignupError("telegramUsername");
                    }}
                  />
                  <AuthField
                    id="signup-phone"
                    label="Mobile number (optional)"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    placeholder="+919876543210"
                    hint="Enter +91 followed by 10 digits for automated calls."
                    value={phone}
                    error={signupErrors.phone}
                    onChange={(v) => {
                      setPhone(v);
                      clearSignupError("phone");
                    }}
                  />
                  <div className="grid min-w-0 content-start gap-1.5">
                    <Label htmlFor="signup-language">Preferred alert language</Label>
                    <Select
                      value={language}
                      onValueChange={(value) => {
                        setLanguage(value as ContactLanguage);
                        clearSignupError("language");
                      }}
                    >
                      <SelectTrigger id="signup-language" className="h-11 w-full md:h-10">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="en">English</SelectItem>
                        <SelectItem value="hi">Hindi</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <Button
                  type="submit"
                  size="lg"
                  disabled={signupSubmitting}
                  className="h-11 w-full sm:w-auto sm:px-8"
                >
                  {signupSubmitting ? "Creating account…" : "Sign up & continue"}
                </Button>
              </form>
            </TabsContent>
          </Tabs>
        </Card>

        <aside className="min-w-0">
          <Card>
            <CardHeader>
              <CardDescription className="text-xs font-semibold tracking-[0.18em] uppercase">
                No account needed
              </CardDescription>
              <CardTitle>Start in Guest mode</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-sm text-muted-foreground">
              <p>
                Prefer a one-off check without saving a profile? Use Guest mode with the same train
                form and type your contact details per trip.
              </p>
              <Button asChild variant="outline" className="w-full justify-between">
                <Link to="/guest">
                  Continue as Guest
                  <ArrowRight aria-hidden="true" className="size-4" />
                </Link>
              </Button>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

function AuthField({
  id,
  label,
  value,
  onChange,
  error,
  hint,
  ...rest
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  hint?: string;
  type?: string;
  placeholder?: string;
  autoComplete?: string;
  inputMode?: "tel" | "text" | "email";
}) {
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        aria-invalid={error ? true : undefined}
        className="h-11 md:h-10"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        {...rest}
      />
      {hint && !error && <p className="text-xs text-muted-foreground">{hint}</p>}
      {error && <p className="text-xs font-medium text-destructive">{error}</p>}
    </div>
  );
}
