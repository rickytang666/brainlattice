import { useId, useState } from "react";
import { IconCheck, IconChevronDown } from "@tabler/icons-react";
import { ProviderIcon } from "../ProviderIcon";
import { PROVIDERS, providerInfo, type Provider } from "../../llmKey";

interface ProviderSelectProps {
  value: Provider | null;
  onChange: (provider: Provider) => void;
  labelId: string;
}

// a native select can't show logos in its options
export function ProviderSelect({ value, onChange, labelId }: ProviderSelectProps) {
  const id = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const open = () => {
    setActiveIndex(
      Math.max(
        0,
        PROVIDERS.findIndex((p) => p.id === value),
      ),
    );
    setIsOpen(true);
  };

  const select = (index: number) => {
    onChange(PROVIDERS[index].id);
    setIsOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        open();
      }
      return;
    }
    if (e.key === "ArrowDown") setActiveIndex((i) => Math.min(i + 1, PROVIDERS.length - 1));
    else if (e.key === "ArrowUp") setActiveIndex((i) => Math.max(i - 1, 0));
    else if (e.key === "Home") setActiveIndex(0);
    else if (e.key === "End") setActiveIndex(PROVIDERS.length - 1);
    else if (e.key === "Enter" || e.key === " ") select(activeIndex);
    else if (e.key === "Escape") setIsOpen(false);
    else return;
    e.preventDefault();
  };

  return (
    <div className="relative">
      <button
        id={`${id}-button`}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={`${id}-list`}
        aria-labelledby={`${labelId} ${id}-button`}
        aria-activedescendant={isOpen ? `${id}-${activeIndex}` : undefined}
        // safari blurs a pressed button, which would close the list just before the click reopens it
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          // safari doesn't focus a clicked button, and closing on an outside click relies on blur
          e.currentTarget.focus();
          if (isOpen) setIsOpen(false);
          else open();
        }}
        onKeyDown={handleKeyDown}
        onBlur={() => setIsOpen(false)}
        className="w-full h-[30px] flex items-center gap-2 bg-card border border-border rounded-md px-2.5 text-foreground outline-none focus:border-primary"
      >
        {value ? (
          <>
            <ProviderIcon provider={value} />
            {providerInfo(value).label}
          </>
        ) : (
          <span className="text-muted-foreground">Choose a provider</span>
        )}
        <IconChevronDown
          className={`w-4 h-4 ml-auto text-muted-foreground ${isOpen ? "rotate-180" : ""}`}
          stroke={1.75}
        />
      </button>
      {isOpen && (
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-labelledby={labelId}
          className="absolute z-10 left-0 right-0 top-full mt-1 p-1 bg-card border border-border rounded-md"
        >
          {PROVIDERS.map((provider, index) => (
            <li
              key={provider.id}
              id={`${id}-${index}`}
              role="option"
              aria-selected={provider.id === value}
              // keeps focus on the button, whose blur would close the list before the click lands
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => select(index)}
              className={`flex items-center gap-2 px-2 py-1.5 rounded text-foreground cursor-pointer ${
                index === activeIndex ? "bg-muted" : ""
              }`}
            >
              <ProviderIcon provider={provider.id} />
              {provider.label}
              {provider.id === value && <IconCheck className="w-4 h-4 ml-auto text-primary" stroke={1.75} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
