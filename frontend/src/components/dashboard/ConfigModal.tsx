import { useId, useState } from "react";
import { X, Key, Eye, EyeOff, TriangleAlert } from "lucide-react";
import { ProviderSelect } from "./ProviderSelect";
import { cleanKey, keyMismatch, providerInfo, readLLMKey, saveLLMKey } from "../../llmKey";

interface ConfigFormProps {
  onClose: () => void;
  onConfigSaved?: () => void;
}

interface ConfigModalProps extends ConfigFormProps {
  isOpen: boolean;
}

export default function ConfigModal({ isOpen, ...formProps }: ConfigModalProps) {
  // mounting on open makes the form start from what is saved, dropping unsaved edits
  return isOpen ? <ConfigForm {...formProps} /> : null;
}

function ConfigForm({ onClose, onConfigSaved }: ConfigFormProps) {
  const id = useId();
  const [saved] = useState(readLLMKey);
  const [provider, setProvider] = useState(saved?.provider ?? null);
  const [apiKey, setApiKey] = useState(saved?.apiKey ?? "");
  const [showKey, setShowKey] = useState(false);

  const info = provider && providerInfo(provider);
  const warning = provider && keyMismatch(provider, apiKey);
  const needsProvider = !provider && apiKey !== "";

  const handleSave = () => {
    if (needsProvider) return;
    saveLLMKey(provider, apiKey);
    onConfigSaved?.();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm">
      <div className="bg-card border border-border rounded-xl w-full max-w-md shadow-2xl shadow-black/20 overflow-hidden">
        <div className="flex items-center justify-between p-4 border-b border-border">
          <div className="flex items-center gap-2 text-primary">
            <Key className="w-4 h-4" />
            <h3 className="font-semibold text-base">API Configuration</h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-1 text-muted-foreground hover:text-destructive transition-colors rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-6">
          <span id={`${id}-provider`} className="block text-sm font-medium text-foreground mb-2">
            Provider
          </span>
          <ProviderSelect value={provider} onChange={setProvider} labelId={`${id}-provider`} />
          <div className="flex items-center justify-between text-sm font-medium text-foreground mb-2 mt-4">
            <label htmlFor={`${id}-key`}>API key</label>
            {info && (
              <a
                href={info.keysUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-normal text-primary hover:underline"
              >
                Get a key
              </a>
            )}
          </div>
          <div className="relative">
            <input
              id={`${id}-key`}
              type={showKey ? "text" : "password"}
              value={apiKey}
              onChange={(e) => setApiKey(cleanKey(e.target.value))}
              placeholder={info?.placeholder}
              autoComplete="off"
              aria-describedby={`${id}-hint`}
              className="w-full bg-background border border-border rounded-lg px-3 py-2 pr-10 text-sm text-foreground focus:outline-none focus:border-primary transition-colors font-mono"
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSave();
                if (e.key === "Escape") onClose();
              }}
            />
            <button
              type="button"
              onClick={() => setShowKey((v) => !v)}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground transition-colors"
              title={showKey ? "Hide" : "Show"}
            >
              {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          <div id={`${id}-hint`} role="status" className="text-xs leading-relaxed">
            {(warning || needsProvider) && (
              <p className="flex gap-1.5 mt-2 text-foreground">
                <TriangleAlert className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-500" />
                {needsProvider ? "Choose the provider this key is from." : warning}
              </p>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-4 mb-6 leading-relaxed">
            Your API key is stored in your browser and sent to our server only
            when you upload a PDF, open a note or export. It is kept there
            only while a job runs.{" "}
            <span className="text-amber-500/80 font-medium tracking-wide">
              Clearing your browser cache will remove this key and your
              anonymous project history.
            </span>
          </p>
          <div className="flex justify-end gap-3">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              disabled={needsProvider}
              className="px-4 py-2 bg-primary hover:bg-primary/80 disabled:opacity-50 disabled:pointer-events-none text-primary-foreground rounded-lg text-sm font-bold transition-colors shadow-lg shadow-primary/20"
            >
              Save Key
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
