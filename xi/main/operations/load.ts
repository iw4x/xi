import {
  classify_error,
  classify_tree,
} from "./classify";

import type {
  failure,
} from "../../shared/view";

import type {
  credential_store,
  load_status,
  load_value,
  operation,
  store,
  tree,
} from "../core/contract";

// Load the persistent state from which the machine starts. The idea here
// is to give the machine enough information to decide where to start
// without having it perform any I/O itself.
//
// Note that all we need to know about a saved Steam token at this point
// is which account it belongs to. The sign-in operation, should we get
// to it, will load the token from the credential store again. This way
// we don't have to carry the token around in the machine's state in the
// meantime.
//
// We ignore the cancellation signal here. The only way to abandon this
// operation is to close Xi, in which case the runtime will discard its
// outcome. And there is normally very little work to interrupt here
// (a few local reads).
//
// @@ If loading the credential store ends up taking a significant amount
//    of time on some platforms, we may need to revisit this.
//
export interface load_deps
{
  readonly store:       store;
  readonly credentials: credential_store;
  readonly make_tree:   (root: string) => tree;
}

export function
make_load (deps: load_deps): operation<null, load_value, never, failure>
{
  return async () =>
  {
    // Start with the record since pretty much everything we do from here
    // on depends on what we find in it. In particular, if there is an
    // installation, it is the record that tells us where to look for its
    // state on disk.
    //
    // There is a distinction here between a record that we couldn't load
    // and the store telling us there is no record yet. The latter is what
    // we expect to see the first time Xi is run and is something the
    // machine knows how to deal with. If the store failed to load the
    // record, then we cannot safely make any assumptions about what has
    // already been committed.
    //
    const l = await deps.store.load ();

    if (l.kind === "failed")
      return {kind: "failed", failure: classify_error (l.error)};

    const record: load_status = l;

    // See if we have a saved token with which we could potentially sign
    // in. Note that we do this regardless of what we found in the store.
    // It is quite possible for the credential store to contain a token
    // without there being a corresponding committed record (recall that
    // we save the token before committing the record).
    //
    // Whether this token is of any use to us in the state we are starting
    // from is for the machine to figure out. All we do here is report
    // which account we have a token for.
    //
    // If for some reason we cannot load the token (say, the platform can
    // no longer decrypt it), then as far as the machine is concerned we
    // don't have one. The worst that should come out of this is having
    // to ask the user to sign in again. The credential store will have
    // logged the details of the failure, so there is nothing particularly
    // useful we could add to the diagnostic here.
    //
    // Note that successfully loading a token doesn't tell us whether Steam
    // will still accept it. We will find that out if and when we attempt
    // to sign in with it.
    //
    const c     = await deps.credentials.load ();
    const token = c.kind === "saved" ? {account: c.account} : null;

    // If we have an installation, then there is one more piece of state
    // we need to consult before we can hand things over to the machine.
    //
    // Recall that a commit of IW4x's content can span multiple runs of Xi.
    // In particular, we could have been stopped at some point after
    // writing the commit journal and before getting around to removing
    // it. In this case the record alone doesn't tell us whether the
    // installation is in a state in which it can be used.
    //
    // We only look for the journal in the installation referred to by
    // the record. If there is no installation in the record, then there
    // is no installation tree for us to consult at this point.
    //
    const i = record.kind === "loaded" ? record.record.installation : null;
    let journal = false;

    if (i !== null)
    {
      // For our purposes here it is sufficient to know whether commit.json
      // exists. We leave interpreting its contents to the operation that
      // will actually have to finish the commit.
      //
      // In particular, a journal with contents that we will subsequently
      // fail to make sense of should still get us onto the recovery path.
      // We don't want the machine to proceed under the assumption that
      // the installation is ready simply on account of the journal being
      // malformed.
      //
      const r = await deps.make_tree (i.root).read_state ("commit.json");

      // Note that we cannot treat a failure to read the journal the same
      // way we treated a failure to read the saved token above. Here we
      // would be making a potentially incorrect assertion about the state
      // of the installation.
      //
      // Consider, for example, an installation on a drive that is no
      // longer accessible. We have no way of knowing whether there was
      // a commit in progress the last time we had access to it.
      //
      if (r.kind === "failed")
        return {kind: "failed", failure: classify_tree (r.error)};

      journal = r.value !== null;
    }

    // At this point we have enough information for the machine to decide
    // where to go next. Note that we haven't attempted to recover anything
    // here. If some work needs to be done before the installation can be
    // used, the machine will arrange for it as a separate operation.
    //
    return {kind: "done", value: {record, token, journal}};
  };
}
