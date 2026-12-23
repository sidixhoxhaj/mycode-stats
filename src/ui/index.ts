// The shared UI kit. Atoms are single controls; molecules combine them.
// Organisms (sidebar, charts) live in src/components, screens in src/views.
export { platform, type Platform } from "./platform";
export { Button, IconButton } from "./atoms/Button";
export { Segmented, type SegmentOption } from "./atoms/Segmented";
export { Switch } from "./atoms/Switch";
export { Meter } from "./atoms/Meter";
export { Swatch, ToolTile } from "./atoms/Swatch";
export { HeaderSelect, Select } from "./atoms/Select";
export { Card } from "./molecules/Card";
export { CopyAddress } from "./molecules/CopyAddress";
export { CopyCommand } from "./molecules/CopyCommand";
export { Stat } from "./molecules/Stat";
export { Legend } from "./molecules/Legend";
export { FitSquares, SquareRow, Squares } from "./atoms/Squares";
export { MeterTile } from "./molecules/MeterTile";
export { ListRow } from "./molecules/ListRow";
export { PageNav, Pager, usePages } from "./molecules/Pager";
export { Dialog } from "./molecules/Dialog";
export { pressable } from "./pressable";
