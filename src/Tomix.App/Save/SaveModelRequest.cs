using Tomix.App.State;
using Tomix.Core.Models;

namespace Tomix.App.Save;

public sealed record SaveModelRequest(
    ModelReference Model,
    string? OutputPath,
    string Serialization,
    bool Overwrite,
    bool SupportingFiles,
    bool FixBpa = false,
    string[]? BpaRules = null,
    ModelReference? SyncTarget = null,
    bool Force = false,
    MirrorParameterEdits? ParameterEdits = null);
