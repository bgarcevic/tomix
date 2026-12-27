using Tomix.App.State;
using Tomix.Core.Models;

namespace Tomix.App.Tests;

public sealed class MirrorParameterStoreTests
{
    [Theory]
    [InlineData("Sandbox East", "SALES", true)]
    [InlineData("Sandbox%20East", "Sales", true)]
    [InlineData("Other East", "Sales", false)]
    [InlineData("Sandbox East", "Other", false)]
    [InlineData("Sandbox East", null, false)]
    public void DestinationComparisonsFollowTheNamedServerAndDatabase(string server, string? database, bool matches)
    {
        var mirror = ModelReference.Remote("powerbi://api.powerbi.com/v1.0/myorg/Sandbox%20East", "Sales");
        Assert.Equal(matches, MirrorParameterStore.SameTarget(mirror, ModelReference.Remote(server, database)));
    }

    [Fact]
    public void SettingsArePrivateAndBoundToThePrimaryAndDestinationAcrossReopen()
    {
        using var config = new TempDir();
        using var source = new TempDir();
        var primary = new ModelReference(source.Path);
        var mirror = ModelReference.Remote("powerbi://api.powerbi.com/v1.0/myorg/Sandbox%20East", "Sales");
        var store = new MirrorParameterStore(config.Path);
        store.Write(primary, mirror, new Dictionary<string, string> { ["Database"] = "Test" });
        var reopened = new MirrorParameterStore(config.Path);
        var settings = reopened.Read(primary, ModelReference.Remote("Sandbox East", "SALES"));
        Assert.Equal("Test", settings.Values["Database"]);
        Assert.Empty(reopened.Read(primary, mirror with { Database = "Other" }).Values);
        Assert.Empty(reopened.Read(new ModelReference(config.Path), mirror).Values);
        var alias = new ModelReference(source.Path.ToUpperInvariant());
        if (Directory.Exists(alias.Value))
            Assert.Equal(settings.Revision, reopened.Read(alias, mirror).Revision);

        var path = Assert.Single(Directory.GetFiles(Path.Combine(config.Path, "mirror-parameters")));
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
        store.Write(primary, mirror, new Dictionary<string, string>());
        Assert.Empty(reopened.Read(primary, mirror).Values);
        Assert.Throws<InvalidOperationException>(() => reopened.AcquireDeployment(primary, mirror, settings.Revision));
    }
}
