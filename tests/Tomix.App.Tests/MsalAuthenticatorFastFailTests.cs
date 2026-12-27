using System.Diagnostics;
using Microsoft.Identity.Client;
using Tomix.Auth;
using Tomix.Core.Authentication;

namespace Tomix.App.Tests;

/// <summary>
/// Live-model QA finding: a workspace sync with no cached login stalled ~4.5 minutes with no
/// output before failing. Token acquisition must gate on the auth-state sidecar (never opening
/// the OS-keystore-backed MSAL cache when there is no recorded login) and cap the silent
/// acquisition with a hard timeout.
/// </summary>
public sealed class MsalAuthenticatorFastFailTests
{
    private sealed record CachedAccount(string Username, string Id) : IAccount
    {
        public string Environment => "login.microsoftonline.com";
        public AccountId HomeAccountId => new(Id);
    }

    [Theory]
    [InlineData("second.home", "renamed@example.com", true)]
    [InlineData(null, "CHOSEN@example.com", true)]
    [InlineData("missing.home", "chosen@example.com", false)]
    [InlineData(null, "missing@example.com", false)]
    public void ReadsTheSelectedAccountFromAMultiAccountCache(string? homeId, string recordedUsername, bool found)
    {
        var first = new CachedAccount("first@example.com", "first.home");
        var selected = new CachedAccount("chosen@example.com", "second.home");
        var state = new AuthState(AuthMethod.Interactive, recordedUsername, "guest-tenant", null, null, null, homeId);

        var account = MsalAuthenticator.SelectedAccount([first, selected], state);

        Assert.Same(found ? selected : null, account);
    }

    [Fact]
    public void LegacyUsernameThatMatchesTwoDifferentAccountsRequiresNewSelection()
    {
        var state = new AuthState(AuthMethod.DeviceCode, "guest@example.com", "guest-tenant", null, null, null);
        Assert.Null(MsalAuthenticator.SelectedAccount(
            [new CachedAccount(state.Username, "first.home"), new CachedAccount(state.Username, "second.home")], state));
    }

    [Fact]
    public async Task GetTokenAsync_NoRecordedLogin_FailsFast()
    {
        using var dir = new TempDir();
        var authenticator = new MsalAuthenticator(
            MsalAuthSettings.Default,
            cacheDirectory: dir.Path,
            stateFile: dir.Combine("auth-state.json"),
            credentialFile: dir.Combine("credentials.json"));

        var stopwatch = Stopwatch.StartNew();
        var ex = await Assert.ThrowsAsync<AuthenticationRequiredException>(
            () => authenticator.GetTokenAsync("powerbi://api.powerbi.com/v1.0/myorg/ws", CancellationToken.None));
        stopwatch.Stop();

        Assert.Contains("tx auth login", ex.Message);
        // The gate must not open the keystore-backed MSAL cache — that can block for minutes.
        Assert.True(stopwatch.Elapsed < TimeSpan.FromSeconds(5),
            $"Expected an immediate failure, took {stopwatch.Elapsed}.");
    }

    [Fact]
    public async Task GetTokenAsync_RefusesCredentialsFromAnotherServicePrincipal()
    {
        using var dir = new TempDir();
        var statePath = dir.Combine("auth-state.json");
        var credentialsPath = dir.Combine("credentials.json");
        new AuthStateStore(statePath).Save(new AuthState(AuthMethod.ServicePrincipalSecret, "app:selected",
            "tenant", "selected", null, null));
        new CredentialStore(credentialsPath).Save(new AuthLoginOptions(AuthMethod.ServicePrincipalSecret,
            Tenant: "tenant", ClientId: "previous", ClientSecret: "test-secret"));
        var authenticator = new MsalAuthenticator(MsalAuthSettings.Default, dir.Path, statePath, credentialsPath);

        var ex = await Assert.ThrowsAsync<AuthenticationRequiredException>(() =>
            authenticator.GetTokenAsync("powerbi://api.powerbi.com/v1.0/myorg/Sales", CancellationToken.None));

        Assert.Contains("no saved credentials", ex.Message);
    }

    [Fact]
    public async Task WithTimeoutAsync_HungAcquisition_SurfacesActionableError()
    {
        var hung = new TaskCompletionSource<AccessToken>();

        var ex = await Assert.ThrowsAsync<AuthenticationRequiredException>(
            () => MsalAuthenticator.WithTimeoutAsync(
                hung.Task, TimeSpan.FromMilliseconds(50), CancellationToken.None));

        Assert.Contains("Timed out", ex.Message);
        Assert.Contains("tx auth login", ex.Message);
    }

    [Fact]
    public async Task WithTimeoutAsync_CompletedAcquisition_ReturnsToken()
    {
        var token = new AccessToken("token", DateTimeOffset.UtcNow.AddHours(1));

        var result = await MsalAuthenticator.WithTimeoutAsync(
            Task.FromResult(token), TimeSpan.FromSeconds(30), CancellationToken.None);

        Assert.Equal("token", result.Token);
    }

    [Fact]
    public async Task WithTimeoutAsync_Cancelled_ThrowsCancellation_NotTimeout()
    {
        var hung = new TaskCompletionSource<AccessToken>();
        using var cts = new CancellationTokenSource();
        cts.CancelAfter(TimeSpan.FromMilliseconds(20));

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => MsalAuthenticator.WithTimeoutAsync(
                hung.Task, TimeSpan.FromMinutes(5), cts.Token));
    }
}
