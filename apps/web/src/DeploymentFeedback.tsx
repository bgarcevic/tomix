import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { DataTarget } from './session';

export function WorkspaceProgress({ started, target, message }: { started: number; target?: DataTarget; message: string }) {
    const [elapsed, setElapsed] = useState(() => Math.floor((Date.now() - started) / 1000));
    useEffect(() => {
        const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
        return () => window.clearInterval(timer);
    }, [started]);
    return <div className="workspace-progress">
        <LoaderCircle size={16} aria-hidden="true" />
        <div>
            <p role="status">{message}</p>
            {target && <p className="workspace-progress-target">{target.database} on {target.server}</p>}
        </div>
        <span aria-label="Elapsed time" role="timer">{elapsed}s</span>
    </div>;
}

export function errorMessage(reason: unknown, legacySetup = false) {
    const code = reason instanceof Error && 'code' in reason ? reason.code : undefined;
    if (legacySetup && code === 'TOMIX_CONFIRMATION_REQUIRED')
        return 'This database already exists. To use it as the mirror, allow saves to replace its definition.';
    if (code === 'TOMIX_AUTH_REQUIRED')
        return 'Choose File → Connect to a Model… and sign in with Microsoft, then try again.';
    return reason instanceof Error ? reason.message : String(reason);
}

export function deploymentError(reason: unknown) {
    if (reason instanceof Error && 'code' in reason && reason.code === 'TOMIX_SESSION_DISCONNECTED')
        return 'The connection closed before Tomix could confirm the outcome. Check the destination before deploying again.';
    return errorMessage(reason);
}

export function DeployConsequences({ pending }: { pending: boolean }) {
    return <div className="deploy-consequences">
        <p>Deployment creates the mirror or replaces its definition, including roles and partitions.
            An existing mirror keeps its model culture and collation.
            Replacing partitions can clear processed data. Use Refresh model to process them afterward.</p>
        {pending && <p>Your pending edits stay in this session. Deployment uses the primary definition saved on disk.</p>}
    </div>;
}
