import mongoose from "mongoose";

const userSchema = new mongoose.Schema({
    discord_id: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    avatar: { type: String, default: null },
    email: { type: String, default: null },
});

const User = mongoose.model("User", userSchema);

export default User;
