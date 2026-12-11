import mongoose from "mongoose";

const userSchema = new mongoose.Schema({
  discord_id: {
    type: String,
    required: true,
    unique: true,
  },
  name: {
    type: String,
    required: true,
  },
  avatar: {
    type: String,
    default: null,
  },
  email: {
    type: String,
    default: null,
  },
  display_name: {
    type: String,
    trim: true,
    maxlength: 32,
    default: "",
  },
  bio: {
    type: String,
    trim: true,
    maxlength: 160,
    default: "",
  },
  profile_public: {
    type: Boolean,
    default: false,
  },
});

const User = mongoose.model("User", userSchema);

export default User;
