import api from "./axios";

export const getPublicSettings = () => api.get("/settings/status").then((res) => res.data);