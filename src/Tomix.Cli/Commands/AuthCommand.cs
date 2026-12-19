using System.CommandLine;
using System.Text.Json.Serialization;
using Spectre.Console;
using Tomix.App.Auth;
using Tomix.App.Config;
using Tomix.App.State;
using Tomix.Auth;
using Tomix.Cli.Output;
using Tomix.Core.Authentication;

namespace Tomix.Cli.Commands;

/// <summary>
/// <c>auth login | status | logout</c> — browser/device-code/service-principal sign-in to
/// Power BI, Fabric, or Azure Analysis Services, caching the token in the OS keystore.
/// </summary>
internal sealed class AuthCommand : ICommandModule
{
    private readonly TomixConfigStore _configStore;
    private readonly CliStateStore _state;

    public AuthCommand(TomixConfigStore configStore, CliStateStore state)
    {
        _configStore = configStore;
        _state = state;
    }

    public Command Build()
    {
        var command = new Command("auth", "Sign in to, out of, and check remote workspaces");
        command.Subcommands.Add(BuildLogin());
        command.Subcommands.Add(BuildLogout());
        command.Subcommands.Add(BuildStatus());
        return command;
    }

    private Command BuildLogin()
    {
        var usernameOption = new Option<string?>("--username") { Description = "Service-principal application (client) id" };
        usernameOption.Aliases.Add("-u");
        var passwordOption = new Option<string?>("--password") { Description = "Pass '-' to read the service-principal client secret from stdin (or use --password-file). The secret itself is never accepted on the command line." };
        AddStdinSentinelValidator(passwordOption, "--password", "--password-file");
        var passwordFileOption = new Option<string?>("--password-file") { Description = "Path to a file containing the service-principal client secret (trailing newline ignored)" };
        var tenantOption = new Option<string?>("--tenant") { Description = "Tenant id or domain (required for service principal)" };
        var identityOption = new Option<bool>("--identity") { Description = "Sign in with a managed identity (Azure-hosted; use --username for user-assigned)" };
        identityOption.Aliases.Add("-I");
        var certificateOption = new Option<string?>("--certificate") { Description = "Certificate file (PEM or PKCS12) for signing in as a service principal" };
        var certificatePasswordOption = new Option<string?>("--certificate-password") { Description = "Pass '-' to read the certificate password from stdin (or use --certificate-password-file). The password itself is never accepted on the command line." };
        AddStdinSentinelValidator(certificatePasswordOption, "--certificate-password", "--certificate-password-file");
        var certificatePasswordFileOption = new Option<string?>("--certificate-password-file") { Description = "Path to a file containing the certificate password (trailing newline ignored)" };
        var deviceCodeOption = new Option<bool>("--device-code") { Description = "Use the device-code flow instead of a local browser" };
        var selectAccountOption = new Option<bool>("--select-account") { Description = "Show the Microsoft account picker in the browser" };
        var clientIdOption = new Option<string?>("--client-id") { Description = "Override the Azure AD client id used for interactive/device-code sign-in" };
        var saveOption = new Option<bool?>("--save") { Description = "Keep the service principal credentials for future sign-ins (default: true). Pass --save false to use them only for this login." };
        var command = new Command("login", "Sign in to a Power BI, Fabric, or Analysis Services account")
        {
            usernameOption,
            passwordOption,
            passwordFileOption,
            tenantOption,
            identityOption,
            certificateOption,
            certificatePasswordOption,
            certificatePasswordFileOption,
            deviceCodeOption,
            selectAccountOption,
            clientIdOption,
            saveOption
        };

        command.Validators.Add(result =>
        {
            if (result.GetValue(selectAccountOption) && ResolveMethod(result.GetValue(identityOption),
                result.GetValue(certificateOption), result.GetValue(usernameOption), result.GetValue(deviceCodeOption)) != AuthMethod.Interactive)
                result.AddError("--select-account requires interactive browser sign-in.");
        });

        command.SetAction(async (parseResult, cancellationToken) =>
        {
            var format = GlobalOptions.OutputFormatValue(parseResult);
            if (!CommandOutput.TryValidateFormat(parseResult, format, "auth login", OutputFormats.Text, OutputFormats.Json))
                return 2;

            var errorFormat = GlobalOptions.ErrorFormatValue(parseResult, format);
            var username = parseResult.GetValue(usernameOption);
            var tenant = parseResult.GetValue(tenantOption);
            var certificate = parseResult.GetValue(certificateOption);
            var useIdentity = parseResult.GetValue(identityOption);
            var useDeviceCode = parseResult.GetValue(deviceCodeOption);

            // The method is resolved from which identity inputs are present; the secret
            // itself is resolved afterwards so an interactive login can be prompted for it.
            var method = ResolveMethod(useIdentity, certificate, username, useDeviceCode);
            var endpoint = parseResult.GetValue(GlobalOptions.Server)
                ?? _state.LoadCurrentSession()?.Server;

            string? password = null;
            if (method == AuthMethod.ServicePrincipalSecret)
            {
                var resolution = AuthSecretResolver.Resolve(
                    parseResult.GetValue(passwordOption),
                    parseResult.GetValue(passwordFileOption),
                    "--password", "--password-file",
                    Console.In.ReadLine,
                    InteractionGate.CanPrompt(parseResult, format)
                        ? () => PromptSecret("Client secret")
                        : null);

                if (resolution.ErrorCode is not null)
                    return WriteSecretError(resolution.ErrorCode, resolution.ErrorMessage!, errorFormat);

                password = resolution.Secret;
                if (password is null)
                    return WriteSecretError(
                        "TOMIX_AUTH_SECRET_REQUIRED",
                        "A client secret is required. Pipe it via '--password -', point to it with --password-file, or run interactively to be prompted.",
                        errorFormat);
            }

            string? certificatePassword = null;
            if (method == AuthMethod.ServicePrincipalCertificate)
            {
                var resolution = AuthSecretResolver.Resolve(
                    parseResult.GetValue(certificatePasswordOption),
                    parseResult.GetValue(certificatePasswordFileOption),
                    "--certificate-password", "--certificate-password-file",
                    Console.In.ReadLine);

                if (resolution.ErrorCode is not null)
                    return WriteSecretError(resolution.ErrorCode, resolution.ErrorMessage!, errorFormat);

                certificatePassword = resolution.Secret;
            }

            var options = new AuthLoginOptions(
                method,
                TargetEndpoint: endpoint,
                Tenant: tenant,
                ClientId: IsServicePrincipal(method) || method == AuthMethod.ManagedIdentity ? username : null,
                ClientSecret: password,
                CertificatePath: certificate,
                CertificatePassword: certificatePassword,
                Save: parseResult.GetValue(saveOption) ?? true,
                SelectAccount: parseResult.GetValue(selectAccountOption));

            var authenticator = CreateAuthenticator(parseResult.GetValue(clientIdOption), tenant);
            var handler = new AuthHandler(authenticator);

            if (method == AuthMethod.Interactive && !OutputFormats.IsJson(format))
                StdErr.MarkupLine(Styling.Muted("Opening the browser to sign in..."));

            var quiet = parseResult.GetValue(GlobalOptions.Quiet);
            var result = await CliSpinner.RunAsync(
                "Authenticating...",
                () => handler.LoginAsync(options, cancellationToken),
                suppress: quiet || OutputFormats.IsJson(format),
                waitingOn: "login.microsoftonline.com");
            return CommandOutput.Render(parseResult, result, format, RenderLogin, data => data.Identity);
        });

        return command;
    }

    private Command BuildStatus()
    {
        var command = new Command("status", "Show authentication status");
        command.SetAction(async (parseResult, cancellationToken) =>
        {
            var format = GlobalOptions.OutputFormatValue(parseResult);
            if (!CommandOutput.TryValidateFormat(parseResult, format, "auth status", OutputFormats.Text, OutputFormats.Json))
                return 2;

            var handler = new AuthHandler(CreateAuthenticator(clientIdOverride: null, tenant: null));
            var result = await handler.StatusAsync(cancellationToken);
            return CommandOutput.Render(parseResult, result, format, RenderStatus, data => FlatAuthStatus.FromResult(data));
        });
        return command;
    }

    private Command BuildLogout()
    {
        var command = new Command("logout", "Sign out and forget the cached credentials");
        command.SetAction(async (parseResult, cancellationToken) =>
        {
            var format = GlobalOptions.OutputFormatValue(parseResult);
            if (!CommandOutput.TryValidateFormat(parseResult, format, "auth logout", OutputFormats.Text, OutputFormats.Json))
                return 2;

            var handler = new AuthHandler(CreateAuthenticator(clientIdOverride: null, tenant: null));
            var result = await handler.LogoutAsync(cancellationToken);
            return CommandOutput.Render(
                parseResult,
                result,
                format,
                data => AnsiConsole.MarkupLine(data.Existed ? Styling.Success("Signed out. Cached credentials were removed.") : Styling.Muted("Not logged in.")));
        });
        return command;
    }

    internal static AuthMethod ResolveMethod(bool useIdentity, string? certificate, string? username, bool useDeviceCode)
    {
        if (useIdentity)
            return AuthMethod.ManagedIdentity;
        if (!string.IsNullOrWhiteSpace(certificate))
            return AuthMethod.ServicePrincipalCertificate;
        if (!string.IsNullOrWhiteSpace(username))
            return AuthMethod.ServicePrincipalSecret;
        return useDeviceCode ? AuthMethod.DeviceCode : AuthMethod.Interactive;
    }

    /// <summary>
    /// Rejects any argv value other than the '-' stdin sentinel: secret values on the command
    /// line leak into shell history and process listings (docs/cli-ux-guidelines.md).
    /// </summary>
    private static void AddStdinSentinelValidator(Option<string?> option, string optionName, string fileOptionName)
        => option.Validators.Add(result =>
        {
            var value = result.GetValueOrDefault<string?>();
            if (value is not null && value != "-")
                result.AddError(
                    $"{optionName} does not accept a secret value on the command line. "
                    + $"Pass '-' to read from stdin or use {fileOptionName}.");
        });

    private static string PromptSecret(string label)
    {
        var errConsole = StdErr.Console();
        return errConsole.Prompt(new TextPrompt<string>($"{label}:").Secret());
    }

    private static int WriteSecretError(string code, string message, string? errorFormat)
    {
        ErrorOutput.Write(
            [new Core.Diagnostics.TomixDiagnostic(
                code,
                Core.Diagnostics.DiagnosticSeverity.Error,
                message)],
            errorFormat);
        return 2;
    }

    private static bool IsServicePrincipal(AuthMethod method)
        => method is AuthMethod.ServicePrincipalSecret or AuthMethod.ServicePrincipalCertificate;

    private MsalAuthenticator CreateAuthenticator(string? clientIdOverride, string? tenant)
        => new(
            AuthSettingsFactory.Resolve(_configStore.Load(), clientIdOverride, tenant),
            messageWriter: Console.Error.WriteLine,
            noticeWriter: notice => StdErr.MarkupLine(Styling.Muted(notice)));

    private static void RenderLogin(AuthLoginResult result)
    {
        AnsiConsole.MarkupLine(Styling.Success("Authenticated"));
        RenderIdentity(result.Identity, includeMethodAndStorage: false);
    }

    private static void RenderStatus(AuthStatusResult result)
    {
        if (!result.LoggedIn || result.Identity is null)
        {
            AnsiConsole.MarkupLine(Styling.Warning("Not logged in"));
            StdErr.MarkupLine(Styling.Guidance("Sign in first with 'tx auth login'."));
            return;
        }

        AnsiConsole.MarkupLine(result.Identity.RequiresInteraction ? Styling.Warning("Sign-in required") : Styling.Success("Logged in"));
        RenderIdentity(result.Identity, includeMethodAndStorage: true);
    }

    private static void RenderIdentity(AuthIdentity identity, bool includeMethodAndStorage)
    {
        var rows = new List<(string, string)>
        {
            ("Account:", identity.Username ?? ""),
            ("Tenant:", identity.TenantId ?? ""),
        };
        if (includeMethodAndStorage)
        {
            rows.Add(("Method:", MethodLabel(identity.Method)));
            rows.Add(("Storage:", identity.Storage ?? ""));
        }

        if (identity.ExpiresOn is { } expires)
            rows.Add(("Expires:", $"{expires.ToLocalTime():yyyy-MM-dd HH:mm:ss}"));
        Styling.WriteKeyValues(rows, indent: "  ");
    }

    private static string MethodLabel(AuthMethod method) => method switch
    {
        AuthMethod.Interactive => "Interactive",
        AuthMethod.DeviceCode => "Device code",
        AuthMethod.ServicePrincipalSecret => "Service principal",
        AuthMethod.ServicePrincipalCertificate => "Service principal (certificate)",
        AuthMethod.ManagedIdentity => "Managed identity",
        _ => method.ToString()
    };

    internal sealed record FlatAuthStatus(
        bool Authenticated,
        bool Expired,
        string Method,
        string? Account,
        string? TenantId,
        bool EncryptedAtRest,
        string KeyStoreMode,
        DateTimeOffset? ExpiresOn,
        string? TokenAccount,
        string? TokenTenantId,
        bool TenantMismatch,
        bool UsernameMismatch,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
        bool RequiresInteraction)
    {
        public static FlatAuthStatus FromResult(AuthStatusResult result)
        {
            var identity = result.Identity;
            var expired = identity?.ExpiresOn is { } exp && exp <= DateTimeOffset.UtcNow;

            string[] osKeyStoreBackends = ["DPAPI", "Keychain", "libsecret"];
            var (encryptedAtRest, keyStoreMode) =
                identity?.Storage is { } storage
                && osKeyStoreBackends.Any(backend => storage.Contains(backend, StringComparison.OrdinalIgnoreCase))
                    ? (true, "OsKeyStore")
                    : (false, "None");

            var tokenAccount = identity?.TokenAccount;
            var tokenTenant = identity?.TokenTenantId;
            var tenantMismatch = tokenTenant is not null
                && identity?.TenantId is not null
                && !string.Equals(tokenTenant, identity.TenantId, StringComparison.OrdinalIgnoreCase);
            var usernameMismatch = tokenAccount is not null
                && identity?.Username is not null
                && !string.Equals(tokenAccount, identity.Username, StringComparison.OrdinalIgnoreCase);

            return new FlatAuthStatus(
                Authenticated: result.LoggedIn && !expired && identity?.RequiresInteraction != true,
                Expired: expired,
                Method: identity?.Method.ToString() ?? "None",
                Account: identity?.Username,
                TenantId: identity?.TenantId,
                EncryptedAtRest: encryptedAtRest,
                KeyStoreMode: keyStoreMode,
                ExpiresOn: identity?.ExpiresOn,
                TokenAccount: tokenAccount,
                TokenTenantId: tokenTenant,
                TenantMismatch: tenantMismatch,
                UsernameMismatch: usernameMismatch,
                RequiresInteraction: identity?.RequiresInteraction == true);
        }
    }
}
