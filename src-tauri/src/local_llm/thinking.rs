//! Chat-template thinking switches passed as `--chat-template-kwargs` (and
//! per-request `chat_template_kwargs`). Templates read their own keys:
//! Nex / gpt-oss style `reasoning_effort`, Qwen3 style `enable_thinking`, and
//! ignore the rest. Some templates validate `reasoning_effort` and raise on a
//! value they don't list (Qwen 4 accepts `xhigh|high|low|off`, so the
//! default `none` fails every request); the off value follows the template.

use std::path::Path;

use serde_json::{json, Value};

/// Template kwargs for one model.
#[derive(Debug, Clone, PartialEq)]
pub struct ThinkingKwargs {
    pub off: Value,
    pub on: Value,
}

impl Default for ThinkingKwargs {
    fn default() -> Self {
        Self::for_template(None)
    }
}

impl ThinkingKwargs {
    /// Kwargs for a model's embedded chat template (`None` = unknown).
    pub fn for_template(template: Option<&str>) -> Self {
        let off_effort = if template.is_some_and(validates_off_not_none) {
            "off"
        } else {
            "none"
        };
        Self {
            off: json!({ "reasoning_effort": off_effort, "enable_thinking": false }),
            on: json!({ "reasoning_effort": "high", "enable_thinking": true }),
        }
    }

    /// Kwargs for a GGUF file; defaults when the header can't be read.
    pub fn for_model(path: &str) -> Self {
        let template = super::gguf::read_metadata(Path::new(path))
            .ok()
            .and_then(|meta| meta.chat_template);
        Self::for_template(template.as_deref())
    }

    pub fn get(&self, thinking: bool) -> &Value {
        if thinking {
            &self.on
        } else {
            &self.off
        }
    }
}

/// The template checks `reasoning_effort` against a list that has `off` but
/// not `none`.
fn validates_off_not_none(template: &str) -> bool {
    let quoted = |word: &str| {
        template.contains(&format!("'{word}'")) || template.contains(&format!("\"{word}\""))
    };
    template.contains("reasoning_effort") && quoted("off") && !quoted("none")
}

#[cfg(test)]
mod tests {
    use super::*;

    const QWEN4: &str = "{%- set reasoning_effort = reasoning_effort | default('high') -%}\
        {%- if reasoning_effort not in ('xhigh', 'high', 'low', 'off') -%}\
        {{- raise_exception('Unexpected reasoning effort ' ~ reasoning_effort) -}}{%- endif -%}";

    #[test]
    fn unknown_or_plain_templates_keep_none() {
        assert_eq!(
            ThinkingKwargs::for_template(None).off["reasoning_effort"],
            "none"
        );
        assert_eq!(
            ThinkingKwargs::for_template(Some("{{ messages }}")).off["reasoning_effort"],
            "none"
        );
        // A template that lists `none` keeps it.
        let lists_none = "{% if reasoning_effort in ['none','low','off'] %}";
        assert_eq!(
            ThinkingKwargs::for_template(Some(lists_none)).off["reasoning_effort"],
            "none"
        );
    }

    #[test]
    fn qwen4_style_template_gets_off() {
        let kwargs = ThinkingKwargs::for_template(Some(QWEN4));
        assert_eq!(kwargs.off["reasoning_effort"], "off");
        assert_eq!(kwargs.off["enable_thinking"], false);
        assert_eq!(kwargs.on["reasoning_effort"], "high");
        assert_eq!(kwargs.get(true)["enable_thinking"], true);
    }
}
