import Fuse from "@zkochan/fuse-native";

import { FuseError } from "./fuse-error.ts";

/**
 * Error thrown when a stream ended or was dropped before all the data of a chunk arrived.
 */
export class StreamLostError extends FuseError {
  public override name = "StreamLostError";

  public constructor(message: string) {
    super(Fuse.EIO, message);
  }
}
