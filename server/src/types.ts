export type {
  BridgeRequest,
  BridgeResponse,
  ConnectedFile,
  RpcRequest,
  RpcResponse,
  WireRequest,
  WireResponse,
} from "./protocol/index.js";

export enum Role {
  Unknown = 0,
  Leader = 1,
  Follower = 2,
}
