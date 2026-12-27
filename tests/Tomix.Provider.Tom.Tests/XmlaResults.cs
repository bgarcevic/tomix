using System.Reflection;
using Microsoft.AnalysisServices;

namespace Tomix.Provider.Tom.Tests;

internal static class XmlaResults
{
    // The AMO XMLA result types expose only non-public constructors (they are server-created), so
    // the fixtures below use reflection to build them. This is the only way to unit-test extraction
    // without a live Analysis Services connection.
    internal static XmlaResultCollection NewCollection(params XmlaMessage[] messages)
    {
        var collection = (XmlaResultCollection)Activator.CreateInstance(typeof(XmlaResultCollection), nonPublic: true)!;
        if (messages.Length > 0)
            AddResult(collection, messages);
        return collection;
    }

    internal static void AddResult(XmlaResultCollection collection, params XmlaMessage[] messages)
    {
        var result = (XmlaResult)Activator.CreateInstance(typeof(XmlaResult), nonPublic: true)!;
        var addMessage = typeof(XmlaMessageCollection).GetMethod(
            "Add", BindingFlags.Instance | BindingFlags.NonPublic)!;
        foreach (var message in messages)
            addMessage!.Invoke(result.Messages, [message]);

        typeof(XmlaResultCollection).GetMethod(
            "Add", BindingFlags.Instance | BindingFlags.NonPublic)!.Invoke(collection, [result]);
    }

    internal static XmlaError NewError(string description, int code = 0)
        => (XmlaError)CreateMessage(typeof(XmlaError), description, code);

    internal static XmlaWarning NewWarning(string description)
        => (XmlaWarning)CreateMessage(typeof(XmlaWarning), description);

    private static XmlaMessage CreateMessage(Type type, string description, int code = 0)
        => (XmlaMessage)Activator.CreateInstance(
            type,
            bindingAttr: BindingFlags.NonPublic | BindingFlags.Instance,
            binder: null,
            args: [code, description, null, null, null],
            culture: null)!;
}
