using Dax.Vpax.Obfuscator.Common;
using Dax.Vpax.Tools;
using Tomix.Core.Models;
using Tomix.Core.Vertipaq;

namespace Tomix.Provider.Vpax.Tests;

public class VpaxRoundTripTests : IDisposable
{
    private readonly string _directory =
        Directory.CreateTempSubdirectory("tomix-vpax-tests-").FullName;

    private readonly VpaxVertipaqAnalyzer _analyzer = new(tokenProvider: null, version: "test");

    public void Dispose()
    {
        Directory.Delete(_directory, recursive: true);
        GC.SuppressFinalize(this);
    }

    [Fact]
    public async Task Import_reads_back_an_exported_package()
    {
        var path = Path.Combine(_directory, "model.vpax");
        VpaxTools.ExportVpax(path, TestDaxModelBuilder.Build());

        var stats = await _analyzer.ImportAsync(path, CancellationToken.None);

        Assert.Equal("TestModel", stats.ModelName);
        Assert.Equal(2, stats.TableCount);
        Assert.Equal(3, stats.ColumnCount);
        Assert.Equal(1000, stats.Columns.Single(c => c.ColumnName == "Amount").TotalSize);
        Assert.Single(stats.Relationships);
    }

    [Fact]
    public async Task Import_missing_file_throws_read_failure()
    {
        var ex = await Assert.ThrowsAsync<VertipaqAnalysisException>(
            () => _analyzer.ImportAsync(Path.Combine(_directory, "missing.vpax"), CancellationToken.None));

        Assert.Equal(VertipaqAnalysisKind.VpaxReadFailed, ex.Kind);
    }

    [Fact]
    public async Task Import_invalid_file_throws_read_failure()
    {
        var path = Path.Combine(_directory, "invalid.vpax");
        await File.WriteAllTextAsync(path, "not a vpax package");

        var ex = await Assert.ThrowsAsync<VertipaqAnalysisException>(
            () => _analyzer.ImportAsync(path, CancellationToken.None));

        Assert.Equal(VertipaqAnalysisKind.VpaxReadFailed, ex.Kind);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Reused_dictionary_keeps_existing_names_and_adds_new_ones(bool samePath)
    {
        var first = Path.Combine(_directory, "first.vpax");
        var second = samePath ? first : Path.Combine(_directory, "second.vpax");
        var original = VpaxVertipaqAnalyzer.WriteObfuscated(TestDaxModelBuilder.Build(), first);
        var seed = ObfuscationDictionary.ReadFrom(original);
        var before = await _analyzer.ImportAsync(first, CancellationToken.None);

        var model = TestDaxModelBuilder.Build();
        model.Tables[0].Columns[0].ColumnName = new Dax.Metadata.DaxName("NewAmount");
        var output = VpaxVertipaqAnalyzer.WriteObfuscated(model, second, seed);

        var updated = ObfuscationDictionary.ReadFrom(output);
        var after = await _analyzer.ImportAsync(second, CancellationToken.None);
        Assert.Equal(Path.ChangeExtension(second, ".dict"), output);
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(output));
        Assert.Equal(seed.Id, updated.Id);
        Assert.Equal(before.Tables.Select(t => t.TableName), after.Tables.Select(t => t.TableName));
        Assert.Equal(seed.GetObfuscated("Amount"), updated.GetObfuscated("Amount"));
        Assert.Contains(after.Columns, c => c.ColumnName == updated.GetObfuscated("NewAmount"));
        if (!samePath)
            Assert.False(ObfuscationDictionary.ReadFrom(original).TryGetObfuscated("NewAmount", out _));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Bad_dictionary_fails_before_connecting_or_overwriting_files(bool exists)
    {
        var path = Path.Combine(_directory, "model.vpax");
        var dictionary = Path.ChangeExtension(path, ".dict");
        if (exists)
            await File.WriteAllTextAsync(dictionary, "private text");
        await File.WriteAllTextAsync(path, "old export");

        var ex = await Assert.ThrowsAsync<VertipaqAnalysisException>(() =>
            _analyzer.ExportAsync(new ModelReference("offline"), path, true, dictionary, CancellationToken.None));

        Assert.Equal(VertipaqAnalysisKind.VpaxReadFailed, ex.Kind);
        Assert.DoesNotContain("private text", ex.Message);
        Assert.Equal("old export", await File.ReadAllTextAsync(path));
        if (exists)
            Assert.Equal("private text", await File.ReadAllTextAsync(dictionary));
    }

    [Fact]
    public async Task Obfuscated_export_writes_dictionary_and_hides_names()
    {
        var path = Path.Combine(_directory, "obfuscated.vpax");

        var dictionaryPath = VpaxVertipaqAnalyzer.WriteObfuscated(TestDaxModelBuilder.Build(), path);

        Assert.Equal(Path.Combine(_directory, "obfuscated.dict"), dictionaryPath);
        Assert.True(File.Exists(path));
        Assert.True(File.Exists(dictionaryPath));

        var stats = await _analyzer.ImportAsync(path, CancellationToken.None);
        Assert.Equal(2, stats.TableCount);
        Assert.DoesNotContain(stats.Tables, t => t.TableName is "Sales" or "Product");

        // Sizes survive obfuscation; only names/expressions are rewritten.
        Assert.Equal(1300, stats.Tables.Max(t => t.ColumnsTotalSize));
    }
}
