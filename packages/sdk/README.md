# @expirygraph/sdk

Runtime SDK for ExpiryGraph: register resource lifetime metadata (never the
secrets themselves), validate operations, workflows and checkpoints before you
run them, receive typed events, and refresh resources through your own bounded
callbacks, always followed by revalidation.

Not published to npm yet; build from the repository. Full guide:
[docs/sdk.md](../../docs/sdk.md).

`VALID` means the declared lifetimes fit under the model's assumptions; it does
not prove authentication, authorization or downstream success.

License: Apache-2.0.
