import { useId, useState } from "react";
import { IconAlertTriangle, IconEye, IconEyeOff, IconX } from "@tabler/icons-react";
import { ErrorMessage } from "../Message";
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
  const [saveBlocked, setSaveBlocked] = useState(false);

  const info = provider && providerInfo(provider);
  const warning = provider && keyMismatch(provider, apiKey);
  const needsProvider = !provider && apiKey !== "";

  const handleSave = () => {
    if (needsProvider) return;
    if (!saveLLMKey(provider, apiKey)) {
      setSaveBlocked(true);
      return;
    }
    onConfigSaved?.();
    onClose();
  };

  return (
    // above the top bar, which it reaches on a phone held sideways
    <div className="fixed inset-0 z-[60] flex overflow-y-auto p-4 bg-[color-mix(in_srgb,var(--background)_88%,transparent)]">
      <div className="m-auto bg-card border border-border rounded-lg w-full max-w-md">
        <div className="flex items-center justify-between py-2.5 pl-5 pr-3 border-b border-border">
          <h3 className="text-[15px] font-semibold">API configuration</h3>
          <button
            onClick={onClose}
            aria-label="Close"
            className="flex items-center justify-center w-[30px] h-[30px] rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <IconX className="w-4 h-4" stroke={1.75} />
          </button>
        </div>
        <div className="p-5">
          <span id={`${id}-provider`} className="block font-medium mb-1.5">
            Provider
          </span>
          <ProviderSelect value={provider} onChange={setProvider} labelId={`${id}-provider`} />
          <div className="flex items-center justify-between mb-1.5 mt-4">
            <label htmlFor={`${id}-key`} className="font-medium">API key</label>
            {info && (
              <a
                href={info.keysUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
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
              className="w-full h-[30px] bg-card border border-border rounded-md pl-2.5 pr-9 font-mono text-[13px] text-foreground placeholder:text-muted-foreground outline-none focus:border-primary"
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSave();
                if (e.key === "Escape") onClose();
              }}
            />
            <button
              type="button"
              onClick={() => setShowKey((v) => !v)}
              className="absolute right-0 top-0 flex items-center justify-center w-[30px] h-[30px] text-muted-foreground hover:text-foreground transition-colors"
              title={showKey ? "Hide" : "Show"}
            >
              {showKey ? <IconEyeOff className="w-4 h-4" stroke={1.75} /> : <IconEye className="w-4 h-4" stroke={1.75} />}
            </button>
          </div>
          <div id={`${id}-hint`} role="status">
            {(warning || needsProvider) && (
              <p className="flex gap-1.5 mt-2">
                <IconAlertTriangle className="w-4 h-4 mt-0.5 shrink-0" stroke={1.75} />
                {needsProvider ? "Choose the provider this key is from." : warning}
              </p>
            )}
          </div>
          <p className="text-muted-foreground mt-4 mb-5">
            Your API key is stored in your browser and sent to our server only
            when you upload a PDF, open a note or export. It is kept there
            only while a job runs.{" "}
            <span className="text-foreground font-medium">
              Clearing your browser cache will remove this key and your
              anonymous project history.
            </span>
          </p>
          {saveBlocked && (
            <ErrorMessage className="mb-5">
              Your browser blocked saving this key. Allow cookies and site data
              for this site in your browser settings, reload the page, then
              save the key again.
            </ErrorMessage>
          )}
          <div className="flex justify-end gap-2">
            <button
              onClick={onClose}
              className="h-[30px] px-3 rounded-md font-medium text-muted-foreground hover:text-foreground transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              disabled={needsProvider}
              className="h-[30px] px-3 rounded-md bg-primary font-medium text-primary-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--primary)_88%,var(--foreground))] disabled:bg-muted disabled:text-muted-foreground disabled:cursor-not-allowed"
            >
              Save key
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
