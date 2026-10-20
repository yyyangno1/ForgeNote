package com.studynotes.service;

import com.studynotes.dto.LoginDTO;
import com.studynotes.dto.RegisterDTO;
import com.studynotes.entity.User;

import java.util.Map;

public interface UserService {
    Map<String, Object> register(RegisterDTO dto);
    Map<String, Object> login(LoginDTO dto);
    User getUserInfo(Long userId);
    void updatePassword(Long userId, String oldPassword, String newPassword);
}
