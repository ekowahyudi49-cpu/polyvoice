export interface AuthUser {
  email: string;
  name: string;
  role: 'user' | 'admin';
}

export interface PublicAuthConfig {
  accessPasswordAvailable: boolean;
  smtpConfigured: boolean;
  needsAdminSetup: boolean;
}
