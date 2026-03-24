export type ErrorCode =
  | "UNAUTHORIZED"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "GATEWAY_ERROR"
  | "CONNECTION_ERROR"
  | "TIMEOUT"
  | "STREAM_ERROR"
  | "INVALID_RESPONSE";

export class HelixClawError extends Error {
  readonly code: ErrorCode;

  constructor(message: string, code: ErrorCode) {
    super(message);
    this.code = code;
    this.name = "HelixClawError";
  }
}

export class AuthError extends HelixClawError {
  constructor(message = "Unauthorized") {
    super(message, "UNAUTHORIZED");
    this.name = "AuthError";
  }
}

export class NotFoundError extends HelixClawError {
  constructor(message = "Not found") {
    super(message, "NOT_FOUND");
    this.name = "NotFoundError";
  }
}

export class RateLimitError extends HelixClawError {
  constructor(message = "Rate limited") {
    super(message, "RATE_LIMITED");
    this.name = "RateLimitError";
  }
}

export class GatewayError extends HelixClawError {
  constructor(message = "Gateway error") {
    super(message, "GATEWAY_ERROR");
    this.name = "GatewayError";
  }
}

export class ConnectionError extends HelixClawError {
  constructor(message = "Connection error") {
    super(message, "CONNECTION_ERROR");
    this.name = "ConnectionError";
  }
}

export class TimeoutError extends HelixClawError {
  constructor(message = "Request timed out") {
    super(message, "TIMEOUT");
    this.name = "TimeoutError";
  }
}

export class StreamError extends HelixClawError {
  constructor(message = "Stream error") {
    super(message, "STREAM_ERROR");
    this.name = "StreamError";
  }
}

export class InvalidResponseError extends HelixClawError {
  constructor(message = "Invalid response") {
    super(message, "INVALID_RESPONSE");
    this.name = "InvalidResponseError";
  }
}
