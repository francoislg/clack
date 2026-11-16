import { vi, type Mock } from "vitest";
import type { ListCommentsApi } from "./listComments.js";

export type MockListCommentsApi = { [K in keyof ListCommentsApi]: Mock<ListCommentsApi[K]> };

/** Every `ListCommentsApi` member as a vitest mock typed from the real signature. Unprogrammed
 *  members return `undefined`. */
export function createListCommentsApiMock(): MockListCommentsApi {
  return {
    findCommentRoot: vi.fn<ListCommentsApi["findCommentRoot"]>(),
    readComments: vi.fn<ListCommentsApi["readComments"]>(),
    postComment: vi.fn<ListCommentsApi["postComment"]>(),
  };
}
